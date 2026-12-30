import type { StudioData } from '../workspace/workspaceModel.js';
import { createHash } from 'node:crypto';
import type { ClientSession, MongoClient } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import { customGrant, type CustomAccess } from './iamRecords.js';
import { verifyCustomWrite } from './iamRoles.js';
import {
  applyCommand,
  isDelegatedLegacyCommand,
  blankWorkspace,
  WorkspaceError,
  type WorkspaceCommand,
} from '../workspace/workspaceCommands.js';

export type ScopedActor = {
  role: 'custom';
  memberId: string;
  access: CustomAccess;
};
type SalesContext = Parameters<typeof verifyCustomWrite>[2];
type SalesMutation = {
  command: WorkspaceCommand;
  requestId: string;
  revision: number;
};

export async function assignedBookingIds(
  c: StudioCollections,
  memberId: string,
  session: ClientSession,
) {
  const assignments = await c.workAssignments
    .find(
      {
        memberId,
        'scope.kind': 'booking',
        status: {
          $in: ['Confirmed', 'In progress', 'Submitted', 'Completed'],
        },
      },
      { session, projection: { 'scope.projectId': 1 } },
    )
    .toArray();
  return new Set(assignments.map(({ scope }) => scope.projectId));
}

export async function salesListInput(
  c: StudioCollections,
  db: MongoClient,
  actor: ScopedActor,
  module: 'estimates' | 'bookings',
) {
  const grant = customGrant(actor, module);
  if (!grant?.list || (grant.scope !== 'assigned' && grant.scope !== 'all'))
    throw new WorkspaceError(403, 'Sales list access required.');
  const contacts = customGrant(actor, 'clients')?.scope;
  return db.withSession((session) =>
    session.withTransaction(
      async () => {
        const row = await c.workspaceData.findOne(
          { _id: 'studio' },
          {
            session,
            projection: {
              revision: 1,
              'data.bookings.id': 1,
              'data.bookings.estimateId': 1,
              'data.bookings.clientId': 1,
              'data.bookings.status': 1,
              'data.bookings.date': 1,
              'data.bookings.events.date': 1,
              'data.quotes.id': 1,
              'data.quotes.clientId': 1,
              'data.quotes.number': 1,
              'data.quotes.accepted': 1,
              'data.quotes.format': 1,
              'data.quotes.bookingId': 1,
              'data.quotes.versions.date': 1,
              'data.quotes.structuredSummary.date': 1,
              ...(contacts === 'all' && {
                'data.clients.id': 1,
                'data.clients.name': 1,
              }),
            },
          },
        );
        if (!row) return { revision: 0, estimates: [], bookings: [] };
        const { data } = row;
        const assigned =
          grant.scope === 'assigned'
            ? await assignedBookingIds(c, actor.memberId, session)
            : undefined;
        const visible = data.bookings.filter(
          (booking) =>
            !assigned ||
            (booking.status !== 'Cancelled' && assigned.has(booking.id)),
        );
        const estimates = new Set(visible.map((booking) => booking.estimateId));
        const names = new Map(
          data.clients?.map((contact) => [contact.id, contact.name]),
        );
        return {
          revision: row.revision,
          estimates: data.quotes
            .filter((quote) => !assigned || estimates.has(quote.id))
            .map((quote) => ({
              id: quote.id,
              number: quote.number || 'Draft estimate',
              ...(quote.format === 'structured' && { structured: true }),
              name: names.get(quote.clientId),
              date:
                quote.structuredSummary?.date ??
                quote.versions?.at(-1)?.date ??
                '',
              status: quote.bookingId
                ? 'Booked'
                : quote.accepted
                  ? 'Accepted'
                  : 'Draft',
            })),
          bookings: visible.map((booking) => ({
            id: booking.id,
            name: names.get(booking.clientId),
            date: booking.events[0]?.date ?? booking.date,
            status: booking.status,
          })),
        };
      },
      { readConcern: { level: 'snapshot' } },
    ),
  );
}

export async function scopedEnquiryInput(
  c: StudioCollections,
  actor: ScopedActor,
  db: MongoClient,
) {
  const grant = customGrant(actor, 'enquiries');
  if (!grant?.details || !['all', 'assigned'].includes(grant.scope))
    throw new WorkspaceError(403, 'Enquiry details access required.');
  const contacts = customGrant(actor, 'clients')?.scope === 'all';
  return db.withSession((session) =>
    session.withTransaction(
      async () => {
        if (c.pilotReaders) await c.pilotReaders.requireCaughtUp(session);
        const row = await c.workspaceData.findOne(
          { _id: 'studio' },
          {
            session,
            projection: {
              revision: 1,
              'data.leads.id': 1,
              'data.leads.clientId': 1,
              'data.leads.source': 1,
              'data.leads.request': 1,
              'data.leads.followup': 1,
              'data.leads.followupNote': 1,
              'data.leads.estimateId': 1,
              'data.bookings.id': 1,
              'data.bookings.status': 1,
              'data.bookings.estimateId': 1,
              'data.quotes.id': 1,
              'data.quotes.bookingId': 1,
              'data.clients.id': 1,
              'data.clients.name': 1,
              ...(contacts && { 'data.clients.phone': 1 }),
            },
          },
        );
        if (!row) return { revision: 0, leads: [], clients: [], quotes: [] };
        const { data } = row;
        const assigned =
          grant.scope === 'assigned'
            ? await assignedBookingIds(c, actor.memberId, session)
            : undefined;
        const estimates = assigned
          ? new Set(
              data.bookings
                .filter(
                  (booking) =>
                    booking.status !== 'Cancelled' && assigned.has(booking.id),
                )
                .map((booking) => booking.estimateId),
            )
          : undefined;
        return {
          revision: c.pilotReaders
            ? await c.pilotReaders.authoritativeRevision(session, row.revision)
            : row.revision,
          leads: data.leads.filter(
            (lead) =>
              !estimates ||
              (!!lead.estimateId && estimates.has(lead.estimateId)),
          ),
          clients: data.clients,
          quotes: data.quotes,
        };
      },
      { readConcern: { level: 'snapshot' } },
    ),
  );
}

export async function customSalesCommand(
  c: StudioCollections,
  db: MongoClient,
  input: SalesMutation,
  locals: SalesContext,
) {
  const { command, requestId, revision } = input;
  if (
    command.type !== 'client.create' &&
    command.type !== 'lead.create' &&
    command.type !== 'lead.followup'
  )
    throw new WorkspaceError(403, 'This action requires additional access.');

  // The alternate authority has its own epoch and idempotency fence.
  if (c.pilotWriter)
    throw new WorkspaceError(
      403,
      'This action is unavailable under the rehearsal writer.',
    );

  const digest = createHash('sha256')
    .update(JSON.stringify(command))
    .digest('hex');
  return db.withSession((session) =>
    session.withTransaction(async () => {
      const actor = await verifyCustomWrite(c, session, locals);
      const clients = customGrant(actor, 'clients');
      const enquiries = customGrant(actor, 'enquiries');
      const canCreateClient = clients?.scope === 'all' && clients.create;
      const allowed =
        command.type === 'client.create'
          ? canCreateClient
          : command.type === 'lead.create'
            ? enquiries?.scope === 'all' &&
              enquiries.details &&
              enquiries.create &&
              (command.clientId ? clients?.scope === 'all' : canCreateClient)
            : enquiries?.scope === 'all' &&
              enquiries.details &&
              enquiries.followup;
      if (!allowed)
        throw new WorkspaceError(
          403,
          'This action requires additional access.',
        );

      const row = await c.workspaceData.findOne({ _id: 'studio' }, { session });
      const before = row?.data ?? blankWorkspace();
      const priorRevision = row?.revision ?? 0;
      if (command.type === 'lead.followup') {
        const lead = before.leads.find((item) => item.id === command.id);
        if (!lead) throw new WorkspaceError(404, 'Enquiry not found.');
      }
      if (
        command.type === 'lead.create' &&
        command.clientId &&
        !before.clients.some((item) => item.id === command.clientId)
      )
        throw new WorkspaceError(404, 'Client not found.');

      const email = locals.workspaceActor.email;
      const replay = row?.replays.find(
        (entry) => entry.requestId === requestId,
      );
      if (replay) {
        if (replay.digest !== digest || replay.actor !== email)
          throw new WorkspaceError(409, 'This request ID was already used.');
        return { revision: priorRevision, result: replay.result };
      }
      if (priorRevision !== revision)
        throw new WorkspaceError(
          409,
          'Another change was saved. Review the updated record and try again.',
        );
      if (command.type === 'lead.followup') {
        const estimateId = before.leads.find(
          (lead) => lead.id === command.id,
        )?.estimateId;
        if (
          estimateId &&
          before.quotes.some(
            (quote) => quote.id === estimateId && quote.bookingId,
          )
        )
          throw new WorkspaceError(
            409,
            'This enquiry has already converted to a booking.',
          );
      }

      const { data, result } = applyCommand(before, command, actor);
      const saved = await c.workspaceData.updateOne(
        { _id: 'studio', revision: priorRevision },
        {
          $set: { data },
          $inc: { revision: 1 },
          $push: { replays: { requestId, digest, actor: email, result } },
        },
        { session, upsert: !row },
      );
      if (!saved.matchedCount && !saved.upsertedCount)
        throw new WorkspaceError(
          409,
          'Another change was saved. Review the updated record and try again.',
        );
      await c.workspaceAudit.insertOne(
        {
          actor: email,
          action: command.type,
          category: 'business',
          target: result.id,
          operationId: requestId,
          result: 'success',
          timestamp: new Date(),
        },
        { session },
      );
      return { revision: priorRevision + 1, result };
    }),
  );
}

export function authorizeDelegatedCommand(
  actor: ScopedActor,
  command: WorkspaceCommand,
  data: StudioData,
) {
  const estimates = customGrant(actor, 'estimates');
  const bookings = customGrant(actor, 'bookings');
  const clients = customGrant(actor, 'clients');
  const enquiries = customGrant(actor, 'enquiries');
  const estimateAccess = estimates?.scope === 'all' && estimates.details;
  const bookingAccess = bookings?.scope === 'all' && bookings.details;
  const denied = () => {
    throw new WorkspaceError(403, 'This action requires additional access.');
  };
  if (!isDelegatedLegacyCommand(command.type)) return denied();

  switch (command.type) {
    case 'client.updateContact':
      if (clients?.scope !== 'all' || !clients.contact) return denied();
      if (!data.clients.some(({ id }) => id === command.id))
        throw new WorkspaceError(404, 'Client not found.');
      return;
    case 'expense.create':
    case 'expense.pay': {
      const expenses = customGrant(actor, 'expenses');
      if (
        expenses?.scope !== 'all' ||
        !(command.type === 'expense.create' ? expenses.create : expenses.pay)
      )
        return denied();
      return;
    }
    case 'shoot.create':
    case 'shoot.reschedule':
    case 'shoot.crew': {
      const calendar = customGrant(actor, 'calendar');
      if (calendar?.scope !== 'all') return denied();
      if (command.type === 'shoot.create') {
        if (!calendar.create || clients?.scope !== 'all') return denied();
        if (!data.clients.some((client) => client.id === command.clientId))
          throw new WorkspaceError(404, 'Client not found.');
      } else {
        if (
          !(command.type === 'shoot.reschedule'
            ? calendar.schedule
            : calendar.release)
        )
          return denied();
        if (!data.shoots.some((shoot) => shoot.id === command.id))
          throw new WorkspaceError(404, 'Standalone shoot not found.');
      }
      return;
    }
    case 'quote.save': {
      if (
        !estimateAccess ||
        !(command.id ? estimates.revise : estimates.create) ||
        clients?.scope !== 'all'
      )
        return denied();
      const quote = data.quotes.find((row) => row.id === command.id);
      if (command.id && (!quote || quote.format === 'structured'))
        throw new WorkspaceError(404, 'Legacy estimate not found.');
      if (quote && command.baseVersion === undefined)
        throw new WorkspaceError(422, 'Use the latest estimate revision.');
      const lead = data.leads.find((row) => row.id === command.leadId);
      if (
        command.leadId &&
        !(enquiries?.scope === 'all' && enquiries.details && enquiries.link)
      )
        return denied();
      if (command.leadId && !lead)
        throw new WorkspaceError(404, 'Enquiry not found.');
      const ids = new Set(
        [quote?.clientId, lead?.clientId, command.clientId].filter(Boolean),
      );
      if (ids.size > 1)
        throw new WorkspaceError(
          422,
          'Use the client already linked to the estimate or enquiry.',
        );
      const clientId = quote?.clientId ?? lead?.clientId ?? command.clientId;
      if (!(clientId ? clients.edit : clients.create)) return denied();
      if (clientId && !data.clients.some((row) => row.id === clientId))
        throw new WorkspaceError(404, 'Client not found.');
      return;
    }
    case 'quote.issue':
    case 'quote.accept': {
      if (
        !estimateAccess ||
        !(command.type === 'quote.issue'
          ? estimates.issue
          : command.recordOnly
            ? estimates.accept
            : bookingAccess && bookings.convert)
      )
        return denied();
      const quote = data.quotes.find((row) => row.id === command.id);
      if (!quote || quote.format === 'structured')
        throw new WorkspaceError(404, 'Legacy estimate not found.');
      if (
        command.type === 'quote.accept' &&
        !command.recordOnly &&
        (quote.accepted !== command.version ||
          !!command.advancePayments?.length ||
          !!command.advanceException)
      )
        return denied();
      return;
    }
    case 'booking.change':
    case 'booking.complete': {
      if (
        !bookingAccess ||
        !(command.type === 'booking.complete'
          ? bookings.complete
          : bookings[command.change.kind])
      )
        return denied();
      if (!data.bookings.some((booking) => booking.id === command.id))
        throw new WorkspaceError(404, 'Booking not found.');
      return;
    }
    default:
      return denied();
  }
}

export async function requireAssignedSalesRecord(
  c: StudioCollections,
  actor: ScopedActor,
  session: ClientSession,
  key: { bookingId?: string; estimateId?: string },
) {
  const assigned = await assignedBookingIds(c, actor.memberId, session);
  if (key.bookingId && !assigned.has(key.bookingId))
    throw new WorkspaceError(404, 'Record not found.');
  const rows = await c.workspaceData.findOne(
    { _id: 'studio' },
    {
      session,
      projection: {
        'data.bookings.id': 1,
        'data.bookings.estimateId': 1,
        'data.bookings.status': 1,
      },
    },
  );
  if (
    !rows?.data.bookings.some(
      (booking) =>
        booking.status !== 'Cancelled' &&
        assigned.has(booking.id) &&
        (key.bookingId
          ? booking.id === key.bookingId
          : booking.estimateId === key.estimateId),
    )
  )
    throw new WorkspaceError(404, 'Record not found.');
}
