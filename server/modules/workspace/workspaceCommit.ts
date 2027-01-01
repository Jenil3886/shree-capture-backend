import { retainBranding } from '../settings/brandingAssets.js';
import { authorizeDelegatedCommand } from '../iam/iamSales.js';
import { verifyCustomWrite } from '../iam/iamRoles.js';
import {
  claimNewDocuments,
  prepareDocumentSequences,
} from '../documents/documentNumbers.js';
import {
  estimateDefaults,
  requireDefaults,
  contactLinks,
} from '../estimates/estimateDefaults.js';
import { createHash } from 'node:crypto';
import { MongoServerError, type Collection, type MongoClient } from 'mongodb';
import { crewTotal } from '../bookings/crew.js';
import {
  syncSchedule,
  openBookingPositions,
} from '../assignments/assignments.js';
import { allocateInOrder, post, report } from '../billing/billing.js';
import { cancelEditing } from '../editing/editing.js';
import { z } from 'zod';
import {
  applyCommand,
  blankWorkspace,
  commandSchema,
  viewFor,
  WorkspaceError,
  type Actor,
} from './workspaceCommands.js';
import type { StudioCollections } from '../../database/database.js';
import { hasPermission } from '../iam/permissions.js';
import { allShoots, toPaise, onMilestone } from './workspaceModel.js';

import {
  readWorkspace,
  type WorkspaceDocument,
} from './workspaceRepository.js';
type Identity = Actor & { email: string };

export type DelegatedContext = Parameters<typeof verifyCustomWrite>[2];
export type CommandActor =
  | Identity
  | ({ role: 'custom'; memberId: string; email: string } & Awaited<
      ReturnType<typeof verifyCustomWrite>
    >);

export const commandRequest = z.object({
  requestId: z.uuid(),
  revision: z.number().int().nonnegative(),
  command: commandSchema,
});

// One conditional update commits each command and its replay receipt together.
export async function commitWorkspaceCommand(
  {
    collections,
    client,
  }: { collections: StudioCollections; client: MongoClient },
  records: Collection<WorkspaceDocument>,
  body: z.infer<typeof commandRequest>,
  actor: CommandActor,
  delegated?: DelegatedContext,
) {
  const { workspaceAudit } = collections;
  if (body.command.type === 'delivery.update')
    throw new WorkspaceError(
      409,
      'Open Editing & Delivery to review this output.',
    );
  const requested = body.command;
  const module = {
    client: 'clients',
    lead: 'enquiries',
    quote: 'estimates',
    booking: 'bookings',
    shoot: 'calendar',
    payment: 'finance',
    expense: 'finance',
    bill: 'finance',
    settings: 'settings',
  }[requested.type.split('.')[0]];
  if (
    !module ||
    (requested.type === 'settings.save' && actor.role !== 'owner') ||
    (actor.role === 'custom'
      ? !delegated
      : !hasPermission(actor.role, module + '.write')) ||
    (requested.type === 'payment.record' &&
      requested.kind !== 'Payment' &&
      actor.role !== 'owner')
  )
    throw new WorkspaceError(403, 'This action requires additional access.');
  const before = await readWorkspace(records);
  if (actor.role === 'custom')
    authorizeDelegatedCommand(actor, requested, before.data);
  const responseData = (data: WorkspaceDocument['data']) =>
    actor.role === 'custom' ? blankWorkspace() : viewFor(data, actor);
  const digest = createHash('sha256')
    .update(JSON.stringify(body.command))
    .digest('hex');
  const replay = before.replays.find(
    (item) => item.requestId === body.requestId,
  );
  if (replay) {
    if (replay.digest !== digest || replay.actor !== actor.email)
      throw new WorkspaceError(
        409,
        'This request ID was already used for a different action.',
      );
    return {
      revision: before.revision,
      data: responseData(before.data),
      result: replay.result,
    };
  }
  if (before.revision !== body.revision)
    throw new WorkspaceError(
      409,
      'Another change was saved. Your form input is still here. Review the updated record and try again.',
    );
  if (body.command.type === 'settings.save' && actor.role === 'owner') {
    const roster = before.data.settings.team;
    if (
      JSON.stringify(
        body.command.settings.team.map(({ id, name, role }) => [
          id,
          name,
          role,
        ]),
      ) !== JSON.stringify(roster.map(({ id, name, role }) => [id, name, role]))
    )
      throw new WorkspaceError(409, 'Manage the roster in Team Members.');
    Object.assign(body.command.settings, { team: roster });
  }
  if (requested.type === 'payment.record' && requested.kind !== 'Payment')
    throw new WorkspaceError(
      403,
      'Use the Owner reversal action on the original receipt.',
    );
  if (requested.type === 'bill.issue') {
    const voided = new Set(
      before.data.finance?.filter((e) => e.type === 'void').map((e) => e.doc),
    );
    const last = before.data.documents
      .filter((d) => d.kind === 'Final Bill' && d.bookingId === requested.id)
      .at(-1);
    if (last && !voided.has(last.id))
      throw new WorkspaceError(
        409,
        'This booking already has a current final bill.',
      );
  }
  if (requested.type === 'shoot.crew') {
    const prior = allShoots(before.data).find((s) => s.id === requested.id);
    if (requested.crew.some((name) => !prior?.crew.includes(name)))
      throw new WorkspaceError(422, 'Add crew using Work Assignments.');
  }
  let command = requested;
  if (
    requested.type === 'quote.save' &&
    !requested.id &&
    !requested.version.paymentTerms
  ) {
    const { approvedPaymentTerms } = await estimateDefaults(collections);
    if (approvedPaymentTerms) {
      command = {
        ...requested,
        version: {
          ...requested.version,
          paymentTerms: approvedPaymentTerms.map((term) => ({
            ...term,
            mode: 'percentage',
          })),
        },
      };
    }
  }
  if (
    [
      'quote.issue',
      'quote.accept',
      'bill.issue',
      'payment.record',
      'expense.pay',
    ].includes(command.type)
  )
    await prepareDocumentSequences(collections, before.data);
  const { data, result } = applyCommand(before.data, command, actor);
  // Only the new document receives today's defaults. Reprints reuse the stored snapshot.
  if (
    requested.type === 'quote.issue' &&
    !before.data.documents.some((d) => d.id === result.id)
  ) {
    const doc = data.documents.find((d) => d.id === result.id);
    if (!doc) throw new WorkspaceError(422, 'Estimate snapshot unavailable.');
    const standard = await requireDefaults(collections);
    const config = (
      await collections.quoteConfiguration.findOne({ _id: 'studio' })
    )?.value;
    const approved = config?.approved ? config : undefined;
    if (
      !doc.studio.contacts.trim() &&
      !doc.studio.email.trim() &&
      !(approved?.phone || approved?.email || approved?.whatsapp)
    )
      throw new WorkspaceError(
        422,
        'Complete studio contact details before issuing.',
      );
    // Older forms copied the studio's reusable wording into every draft.
    const standardText = new Set(
      standard.sections
        .map((section) => section.text)
        .map((text) => text.trim())
        .filter(Boolean),
    );
    doc.terms = (doc.terms ?? '').trim();
    for (const repeated of standardText) {
      if (doc.terms === repeated) doc.terms = '';
      else if (doc.terms.endsWith('\n\n' + repeated))
        doc.terms = doc.terms.slice(0, -repeated.length).trimEnd();
    }
    doc.standard = {
      ...standard,
      startOnNewPage: true,
      formattedTerms: true,
      quotationLayout: 1,
      links: contactLinks(standard, approved),
    };
  }
  const entry = {
    requestId: body.requestId,
    digest,
    actor: actor.email,
    result,
  };
  let after: WorkspaceDocument | null;
  try {
    const write = (session?: import('mongodb').ClientSession) =>
      records.findOneAndUpdate(
        { _id: 'studio', revision: before.revision },
        {
          $set: { data },
          $inc: { revision: 1 },
          $push: { replays: entry },
        },
        { upsert: before.revision === 0, returnDocument: 'after', session },
      );
    const operation = body.command;
    const contactChanged =
      operation.type === 'settings.save' &&
      JSON.stringify(before.data.settings.businessContact) !==
        JSON.stringify(data.settings.businessContact);
    const settingKeys = [
      'name',
      'address',
      'contacts',
      'email',
      'businessContact',
      'businessProfile',
    ] as const;
    const changedSettings =
      operation.type === 'settings.save'
        ? settingKeys.filter(
            (key) =>
              JSON.stringify(before.data.settings[key]) !==
              JSON.stringify(data.settings[key]),
          )
        : [];
    const savedCrew =
      operation.type === 'quote.save' &&
      (crewTotal(operation.version.events) > 0 ||
        crewTotal(
          before.data.quotes.find((q) => q.id === operation.id)?.versions.at(-1)
            ?.events ?? [],
        ) > 0);
    const recording = operation.type === 'quote.accept' && operation.recordOnly;
    const converting =
      operation.type === 'quote.accept' &&
      !recording &&
      !before.data.quotes.find((q) => q.id === operation.id)?.bookingId;
    if (
      delegated ||
      changedSettings.length > 0 ||
      operation.type === 'client.updateContact' ||
      converting ||
      recording ||
      savedCrew ||
      operation.type === 'expense.create' ||
      operation.type === 'expense.pay' ||
      operation.type === 'quote.issue' ||
      operation.type === 'booking.change' ||
      operation.type === 'shoot.crew' ||
      operation.type === 'shoot.reschedule' ||
      operation.type === 'payment.record' ||
      operation.type === 'bill.issue'
    ) {
      after = await client.withSession((session) =>
        session.withTransaction(async () => {
          if (delegated) {
            const current = await verifyCustomWrite(
              collections,
              session,
              delegated,
            );
            authorizeDelegatedCommand(current, operation, before.data);
          }
          if (operation.type === 'expense.create' && operation.jobId) {
            const job = await collections.editingJobs.findOne(
              { _id: operation.jobId },
              { session, projection: { bookingId: 1 } },
            );
            if (!job || job.bookingId)
              throw new WorkspaceError(422, 'Choose a standalone editing job.');
          }
          if (operation.type === 'quote.accept' && (recording || converting)) {
            const booking = data.bookings.find((row) => row.id === result.id);
            const quote = data.quotes.find((row) => row.id === operation.id)!;
            if (
              converting &&
              booking &&
              before.data.quotes.find((row) => row.id === quote.id)
                ?.accepted === operation.version
            ) {
              const due = booking.milestones.reduce(
                (sum, row) =>
                  sum +
                  (row.paymentTrigger === 'booking' ||
                  row.paymentTrigger === 'acceptance'
                    ? toPaise(row.amount)
                    : 0),
                0,
              );
              let applied = 0;
              for (const paymentId of new Set(
                operation.advancePayments ?? [],
              )) {
                const ledger = report(data, []);
                const receipt = ledger.payments.find(
                  (p) =>
                    p.id === paymentId &&
                    p.client === booking.clientId &&
                    p.available > 0,
                );
                if (!receipt)
                  throw new WorkspaceError(
                    422,
                    'One of the selected payments has no available credit.',
                  );
                const project = ledger.projects.find(
                  (p) => p.id === booking.id,
                )!;
                const splits = allocateInOrder(project, receipt.available);
                if (!splits.length) break;
                post(
                  data,
                  [],
                  {
                    requestId: body.requestId,
                    revision: before.revision,
                    client: booking.clientId,
                    operation: {
                      type: 'allocate',
                      payment: receipt.id,
                      splits,
                    },
                  },
                  actor.email,
                  actor.role === 'owner',
                );
                applied += splits.reduce((sum, line) => sum + line.paise, 0);
              }
              const order = data.documents.find(
                (document) => document.id === booking.orderId,
              )!;
              order.received = applied / 100;
              order.rows = booking.milestones.map((row) => ({
                label: row.label,
                agreed: row.amount,
                value: onMilestone(data, booking.id, row.id),
              }));
              if (
                applied < due &&
                (actor.role !== 'owner' || !operation.advanceException)
              )
                throw new WorkspaceError(
                  422,
                  'Apply the expected advance or record an Owner exception for the shortfall.',
                );
              if (applied < due)
                booking.activity.push(
                  'Advance shortfall approved by ' +
                    actor.email +
                    ' · ' +
                    operation.advanceException,
                );
            }
            await workspaceAudit.insertOne(
              {
                actor: actor.email,
                category: 'business',
                operationId: body.requestId,
                action: recording
                  ? 'quote.acceptanceRecorded'
                  : 'quote.bookingConfirmed',
                projectId: booking?.id,
                target: operation.id,
                timestamp: new Date(),
                result: 'success',
              },
              { session },
            );
          }
          const updated = await write(session);
          if (delegated && !updated)
            throw new WorkspaceError(
              409,
              'Another change was saved. Review the updated record and try again.',
            );
          if (
            updated &&
            operation.type === 'settings.save' &&
            changedSettings.includes('businessProfile') &&
            !(await retainBranding(
              client.db(records.dbName),
              data.settings.businessProfile?.branding,
              session,
            ))
          )
            throw new WorkspaceError(
              422,
              'A selected branding image is unavailable. Choose another image.',
            );
          if (updated)
            await claimNewDocuments(collections, session, before.data, data);
          if (updated && (savedCrew || converting)) {
            const booking = converting
              ? data.bookings.find((b) => b.id === result.id)
              : undefined;
            if (converting && !booking)
              throw new WorkspaceError(409, 'Booking creation failed.');
            const quote = data.quotes.find(
              (q) => q.id === (booking?.estimateId ?? result.id),
            )!;
            const version = booking?.version ?? quote.versions.at(-1)!.number;
            const positions = booking
              ? await openBookingPositions(
                  collections,
                  session,
                  data,
                  booking,
                  actor.email,
                )
              : crewTotal(quote.versions.at(-1)!.events);
            if (savedCrew || positions)
              await workspaceAudit.insertOne(
                {
                  actor: actor.email,
                  category: 'business',
                  operationId: body.requestId,
                  ...(booking && { projectId: booking.id }),
                  action: booking
                    ? 'assignment.vacanciesOpened'
                    : 'assignment.requirementsSaved',
                  target: result.id,
                  crew: {
                    estimateId: quote.id,
                    number: quote.number,
                    version,
                    positions,
                  },
                  timestamp: new Date(),
                  result: 'success',
                },
                { session },
              );
          }
          if (
            updated &&
            operation.type === 'expense.create' &&
            operation.reference
          ) {
            const ref = operation.reference.toLowerCase();
            if (
              before.data.expenses.some(
                (x) => x.reference?.toLowerCase() === ref,
              ) ||
              (await collections.teamLedger.findOne(
                { claim: ref },
                { session, projection: { _id: 1 } },
              ))
            )
              throw new WorkspaceError(
                409,
                'This receipt reference is already recorded.',
              );
          }
          if (
            updated &&
            (operation.type === 'payment.record' ||
              operation.type === 'bill.issue' ||
              operation.type === 'quote.issue' ||
              operation.type === 'expense.pay')
          ) {
            await collections.workspaceAudit.insertOne(
              {
                actor: actor.email,
                category: 'business',
                operationId: body.requestId,
                projectId:
                  operation.type === 'payment.record'
                    ? operation.bookingId
                    : operation.id,
                action: operation.type,
                documentNumber:
                  data.documents.find((doc) => doc.id === result.id)?.number ??
                  (operation.type === 'expense.pay'
                    ? data.documents.at(-1)?.number
                    : undefined),
                target: result.id,
                timestamp: new Date(),
                result: 'success',
              },
              { session },
            );
            return updated;
          }
          if (
            updated &&
            (operation.type === 'booking.change' ||
              operation.type === 'shoot.crew' ||
              operation.type === 'shoot.reschedule')
          )
            await syncSchedule(
              collections,
              session,
              data,
              actor.email,
              operation,
            );
          if (
            updated &&
            operation.type === 'booking.change' &&
            operation.change.kind === 'cancel'
          )
            await cancelEditing(
              collections,
              session,
              operation.id,
              actor.email,
              operation.reason,
            );
          if (
            updated &&
            (changedSettings.length > 0 ||
              (delegated && operation.type !== 'quote.accept') ||
              operation.type === 'client.updateContact')
          ) {
            await workspaceAudit.insertOne(
              {
                actor: actor.email,
                category: 'business',
                operationId: body.requestId,
                action: contactChanged
                  ? 'settings.businessContact.updated'
                  : changedSettings.length
                    ? 'settings.business.updated'
                    : operation.type,
                target: contactChanged
                  ? 'businessContact'
                  : changedSettings.length
                    ? 'businessSettings'
                    : result.id,
                ...(changedSettings.length && {
                  changedFields: changedSettings,
                  previousRevision: before.revision,
                  revision: before.revision + 1,
                }),
                timestamp: new Date(),
                result: 'success',
              },
              { session },
            );
          }
          return updated;
        }),
      );
    } else after = await write();
  } catch (error) {
    if (!(error instanceof MongoServerError) || error.code !== 11000)
      throw error;
    if (delegated)
      throw new WorkspaceError(
        409,
        'Another change was saved. Review the updated record and try again.',
      );
    after = null;
  }
  if (!after) {
    const latest = await readWorkspace(records);
    const committed = latest.replays.find(
      (item) => item.requestId === body.requestId,
    );
    if (committed?.digest === digest && committed.actor === actor.email)
      return {
        revision: latest.revision,
        data: responseData(latest.data),
        result: committed.result,
      };
    throw new WorkspaceError(
      409,
      'Another change was saved. Review the updated record and try again.',
    );
  }
  return {
    revision: after.revision,
    data: responseData(after.data),
    result,
  };
}
