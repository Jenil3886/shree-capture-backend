import { claimNewDocuments, prepareDocumentSequences } from '../documents/documentNumbers.js';
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { ClientSession, MongoClient } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import type { EditingJob } from '../editing/editing.js';
import { type StudioData, splits } from '../workspace/workspaceModel.js';
import { projectOptions, financialQuery, financialView, expensePage, legacyPage } from './financeViews.js';
import { blankWorkspace } from '../workspace/workspaceCommands.js';
import { hasPermission } from '../iam/permissions.js';
import { customGrant } from '../iam/iamRecords.js';
import { verifyCustomWrite } from '../iam/iamRoles.js';
import { op, id, request } from './billingValidation.js';
import { report } from './billingReport.js';
import { reject, must, sum } from './billingAmounts.js';
import { post } from './billingPosting.js';

function permitsBillingWrite(
  actor: Parameters<typeof customGrant>[0],
  operation: z.infer<typeof op>,
) {
  const grant = customGrant(actor, 'payments');
  if (grant?.scope !== 'all' || !grant.details) return false;
  switch (operation.type) {
    case 'collect':
      return grant.create === true;
    case 'allocate':
      return grant.allocate === true;
    case 'reverse':
      return operation.kind === 'Refund' && grant.refund === true;
    case 'agreement':
    case 'adjust':
    case 'draft':
      return grant.edit === true;
    case 'issue':
    case 'statement':
      return grant.issue === true;
    default:
      return false;
  }
}

async function assignedFinanceProjects(
  c: StudioCollections,
  session: ClientSession | undefined,
  memberId: string,
) {
  const assignments = await c.workAssignments
    .find(
      {
        memberId,
        'scope.kind': { $in: ['booking', 'editing'] },
        status: { $in: ['Confirmed', 'In progress', 'Submitted', 'Completed'] },
      },
      { session, projection: { scope: 1 } },
    )
    .toArray();
  return {
    bookings: new Set(
      assignments
        .filter((a) => a.scope.kind === 'booking')
        .map((a) => a.scope.projectId),
    ),
    jobs: new Set(
      assignments
        .filter((a) => a.scope.kind === 'editing')
        .map((a) => a.scope.projectId),
    ),
  };
}

async function paymentsScope(
  c: StudioCollections,
  session: ClientSession,
  actor: { email: string; memberId: string } & Parameters<
    typeof customGrant
  >[0],
  data: StudioData,
  jobs: EditingJob[],
) {
  const scope = customGrant(actor, 'payments')?.scope;
  if (scope === 'all') return { data, jobs };
  const own = scope === 'own';
  const { bookings, jobs: jobIds } = own
    ? { bookings: new Set<string>(), jobs: new Set<string>() }
    : await assignedFinanceProjects(c, session, actor.memberId);
  for (const job of jobs) {
    if (jobIds.has(job._id) && job.bookingId) {
      // A linked editing task never authorizes the photography ledger.
      jobIds.delete(job._id);
    }
  }
  const includes = (id?: string) =>
    !!id && (bookings.has(id) || jobIds.has(id));
  const bookingClients = new Map(data.bookings.map((b) => [b.id, b.clientId]));
  const payments = data.payments.flatMap((row) => {
    const allocations = own
      ? []
      : splits(row).filter((part) => includes(part.project));
    if (own ? row.actor !== actor.email : !allocations.length) return [];
    const amount = own
      ? row.amount
      : sum(allocations.map((part) => part.paise)) / 100;
    return [
      {
        id: row.id,
        date: row.date,
        mode: row.mode,
        kind: row.kind,
        amount,
        note: '',
        receiptId: '',
        bookingId: '',
        milestoneId: '',
        clientId: row.clientId ?? bookingClients.get(row.bookingId),
        splits: allocations.map(({ project, paise, milestone }) => ({
          project,
          paise,
          milestone,
        })),
        reverses: row.reverses,
      },
    ];
  });
  const visiblePayments = new Set(payments.map((row) => row.id));
  for (const row of payments)
    if (row.reverses && !visiblePayments.has(row.reverses)) delete row.reverses;
  const scopedBookings = data.bookings.filter((booking) =>
    bookings.has(booking.id),
  );
  const scopedJobs = jobs.filter((job) => jobIds.has(job._id));
  const clientIds = new Set([
    ...scopedBookings.map((booking) => booking.clientId),
    ...scopedJobs.map((job) => job.clientId),
    ...payments.map((payment) => payment.clientId),
  ]);
  const documents = data.documents.filter((doc) =>
    includes(doc.bookingId || doc.jobId),
  );
  return {
    data: {
      ...data,
      clients: data.clients.filter((client) => clientIds.has(client.id)),
      bookings: scopedBookings,
      documents,
      finance: (data.finance || []).filter((entry) => includes(entry.project)),
      payments,
    },
    jobs: scopedJobs,
  };
}

export function billingRoutes(c: StudioCollections, client: MongoClient) {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const actor = res.locals.workspaceActor;
    if (actor.role === 'custom') {
      const payments = customGrant(actor, 'payments');
      const module = ['expenses', 'expense-options'].some(
        (view) => req.query.view === view,
      )
        ? 'expenses'
        : req.query.view === 'legacy'
          ? 'profit-loss'
          : undefined;
      const allowed =
        req.method === 'GET'
          ? module
            ? module === 'expenses' && req.query.view === 'expenses'
              ? ['all', 'assigned'].includes(
                  customGrant(actor, module)?.scope ?? '',
                )
              : customGrant(actor, module)?.scope === 'all'
            : payments?.details &&
              payments.scope !== 'none' &&
              ['history', 'options', 'allocation', 'job'].some(
                (view) => req.query.view === view,
              )
          : req.method === 'POST' &&
            payments?.details &&
            payments.scope === 'all';
      if (!allowed) reject('Finance access required.', 403);
      next();
      return;
    }
    if (
      !hasPermission(
        res.locals.workspaceActor.role,
        req.method === 'GET' ? 'finance.read' : 'finance.write',
      )
    )
      reject('Finance access required.', 403);
    next();
  });
  router.get('/', async (_req, res) => {
    const view =
      _req.query.view === undefined ? undefined : financialQuery(_req.query);
    const actor = res.locals.workspaceActor;
    if (
      actor.role === 'custom' &&
      view?.export &&
      !(
        (view.view === 'expenses' && customGrant(actor, 'expenses')?.export) ||
        (view.view === 'history' && customGrant(actor, 'payments')?.export)
      )
    )
      reject('This role cannot export these records.', 403);

    if (
      actor.role === 'custom' &&
      view &&
      !['expenses', 'expense-options', 'legacy'].includes(view.view)
    ) {
      const result = await client.withSession((session) =>
        session.withTransaction(
          async () => {
            const workspace = await c.workspaceData.findOne(
              { _id: 'studio' },
              { session },
            );
            const jobs = await c.editingJobs
              .find(
                {},
                {
                  session,
                  projection: { 'outputs.files': 0, 'outputs.batches': 0 },
                },
              )
              .toArray();
            const scoped = await paymentsScope(
              c,
              session,
              actor,
              workspace?.data ?? blankWorkspace(),
              jobs,
            );
            const revision = workspace?.revision ?? 0;
            if (view.view === 'options')
              return {
                revision,
                ...projectOptions(scoped.data, scoped.jobs, view),
              };
            const ledger = report(scoped.data, scoped.jobs);
            if (customGrant(actor, 'payments')?.scope !== 'all')
              ledger.payments.forEach((payment) => {
                payment.available = 0;
              });
            return { revision, ...financialView(scoped.data, ledger, view) };
          },
          { readConcern: { level: 'snapshot' } },
        ),
      );
      res.json(result);
      return;
    }
    if (view?.view === 'options' || view?.view === 'expense-options') {
      const [row, jobs] = await Promise.all([
        c.workspaceData.findOne(
          { _id: 'studio' },
          {
            projection: {
              revision: 1,
              'data.clients.name': 1,
              'data.clients.id': 1,
              'data.documents.id': 1,
              'data.documents.number': 1,
              'data.bookings.id': 1,
              'data.bookings.date': 1,
              'data.bookings.events.name': 1,
              'data.bookings.orderId': 1,
              'data.bookings.clientId': 1,
            },
          },
        ),
        c.editingJobs
          .find(view.who ? { clientId: view.who } : {}, {
            projection: { name: 1, ref: 1, bookingId: 1, clientId: 1 },
          })
          .toArray(),
      ]);
      return res.json({
        revision: row?.revision ?? 0,
        ...projectOptions(row?.data ?? blankWorkspace(), jobs, view),
      });
    }
    if (view?.view === 'expenses' || view?.view === 'legacy') {
      const legacy = view.view === 'legacy';
      const readExpenses = async (session?: ClientSession) => {
        const row = await c.workspaceData.findOne(
          { _id: 'studio' },
          {
            session,
            projection: {
              revision: 1,
              'data.clients.id': 1,
              'data.clients.name': 1,
              'data.expenses': 1,
              'data.bookings.id': 1,
              'data.bookings.clientId': 1,
              ...(legacy
                ? {
                    'data.bookings.date': 1,
                    'data.bookings.status': 1,
                    'data.bookings.total': 1,
                    'data.bookings.events.date': 1,
                    'data.payments': 1,
                  }
                : {
                    'data.documents.id': 1,
                    'data.documents.number': 1,
                    'data.documents.projectReference': 1,
                  }),
            },
          },
        );
        const d = row?.data ?? blankWorkspace(),
          revision = row?.revision ?? 0;
        if (legacy) return { revision, ...legacyPage(d, view) };
        if (customGrant(actor, 'expenses')?.scope === 'assigned') {
          const projects = await assignedFinanceProjects(
            c,
            session,
            actor.memberId,
          );
          const jobs = await c.editingJobs
            .find(
              {
                _id: { $in: [...projects.jobs] },
                bookingId: { $exists: false },
              },
              { session, projection: { _id: 1 } },
            )
            .toArray();
          const editable = new Set(jobs.map((job) => job._id));
          d.expenses = d.expenses.filter(
            (expense) =>
              projects.bookings.has(expense.bookingId) ||
              (expense.jobId && editable.has(expense.jobId)),
          );
        }
        const result = expensePage(d, view);
        const ids = result.data.expenses.flatMap((e) =>
          e.jobId ? [e.jobId] : [],
        );
        const jobs = ids.length
          ? await c.editingJobs
              .find(
                { _id: { $in: ids } },
                { session, projection: { name: 1, ref: 1 } },
              )
              .toArray()
          : [];
        return {
          revision,
          total: result.total,
          data: {
            ...result.data,
            jobs: jobs.map((j) => ({
              id: j._id,
              name: j.ref + ' · ' + j.name,
            })),
          },
        };
      };
      const response =
        actor.role === 'custom'
          ? await client.withSession((session) =>
              session.withTransaction(() => readExpenses(session), {
                readConcern: { level: 'snapshot' },
              }),
            )
          : await readExpenses();
      res.json(response);
      return;
    }
    const booking =
      _req.query.booking === undefined
        ? undefined
        : id.safeParse(_req.query.booking);
    if (
      booking &&
      !hasPermission(res.locals.workspaceActor.role, 'bookings.read')
    )
      reject('Booking access required.', 403);
    if (booking && !booking.success) reject('Invalid booking.', 400);
    const result = await client.withSession((session) =>
      session.withTransaction(
        async () => {
          const workspace = await c.workspaceData.findOne(
            { _id: 'studio' },
            {
              session,
              projection: {
                revision: 1,
                'data.clients.id': 1,
                'data.clients.name': 1,
                'data.bookings': 1,
                'data.payments': 1,
                'data.finance': 1,
                'data.documents.id': 1,
                'data.documents.number': 1,
                'data.documents.date': 1,
                'data.documents.total': 1,
                'data.documents.kind': 1,
                'data.documents.client.id': 1,
                'data.documents.bookingId': 1,
                'data.documents.jobId': 1,
              },
            },
          );
          if (!workspace && view)
            return {
              revision: 0,
              ...financialView(
                blankWorkspace(),
                report(blankWorkspace(), []),
                view,
              ),
            };
          if (!workspace)
            return {
              revision: 0,
              projects: [],
              payments: [],
              documents: [],
              events: [],
            };
          const target = booking?.success
            ? must(workspace.data.bookings.find((b) => b.id === booking.data))
            : undefined;
          const jobs = await c.editingJobs
            .find(target ? { clientId: target.clientId } : {}, {
              session,
              projection: { 'outputs.files': 0, 'outputs.batches': 0 },
            })
            .toArray();
          const ledger = report(workspace.data, jobs);
          if (view)
            return {
              revision: workspace.revision,
              ...financialView(workspace.data, ledger, view),
            };
          if (target) {
            const projects = ledger.projects
              .filter((p) => p.client === target.clientId)
              .map(
                ({
                  id,
                  name,
                  client,
                  kind,
                  cancelled,
                  settled,
                  agreed,
                  paid,
                  remaining,
                  milestones,
                  invoice,
                  structured,
                }) => ({
                  id,
                  name,
                  client,
                  kind,
                  cancelled,
                  settled,
                  agreed,
                  paid,
                  remaining,
                  milestones,
                  invoice,
                  structured,
                }),
              );
            return {
              revision: workspace.revision,
              projects,
              events: [],
              payments: [],
              documents: [],
            };
          }
          return {
            ...ledger,
            revision: workspace.revision,
          };
        },
        { readConcern: { level: 'snapshot' } },
      ),
    );
    res.json(result);
  });
  router.post('/', async (req, res) => {
    const parsed = request.safeParse(req.body);
    if (!parsed.success)
      return reject('Check client, amounts, required fields and dates.');
    const body = parsed.data,
      identity = res.locals.workspaceActor,
      { role, email } = identity;
    if (role === 'custom' && !permitsBillingWrite(identity, body.operation))
      reject('This financial action requires additional access.', 403);
    const digest = createHash('sha256')
      .update('billing' + body.client + JSON.stringify(body.operation))
      .digest('hex');
    const result = await client.withSession((session) =>
      session.withTransaction(async () => {
        if (role === 'custom') {
          const current = await verifyCustomWrite(
            c,
            session,
            res.locals as Parameters<typeof verifyCustomWrite>[2],
          );
          if (!permitsBillingWrite(current, body.operation))
            reject('Your financial access changed.', 403);
        }
        const w = must(
          await c.workspaceData.findOne({ _id: 'studio' }, { session }),
        );
        const replay = w.replays.find((r) => r.requestId === body.requestId);
        if (replay) {
          if (replay.digest !== digest || replay.actor !== email)
            reject('Request ID already used.', 409);
          return replay.result;
        }
        if (body.revision !== w.revision)
          reject('Balances changed. Refresh and review before saving.', 409);
        const jobs = await c.editingJobs
          .find({ clientId: body.client }, { session })
          .toArray();
        await prepareDocumentSequences(c, w.data, session);
        const before = { ...w.data, documents: [...w.data.documents] };
        const result = post(
          w.data,
          jobs,
          body,
          email,
          role === 'owner',
          role === 'custom' && body.operation.type === 'reverse',
        );
        await claimNewDocuments(c, session, before, w.data);
        const event = w.data.finance!.at(-1)!;
        if (
          event.project &&
          ['agreement', 'settle', 'adjust'].includes(event.type)
        ) {
          const target = jobs.find((j) => j._id === event.project);
          if (target) {
            const project = report(w.data, jobs).projects.find(
              (x) => x.id === target._id,
            )!;
            const entry = {
              actor: email,
              at: event.at,
              message: 'Billing · ' + event.type + ' · ' + event.reason,
            };
            await c.editingJobs.updateOne(
              { _id: target._id },
              {
                $push: { history: entry },
                $set: { amount: project.agreed! / 100 },
                $inc: { revision: 1 },
              },
              { session },
            );
          }
        }
        const op = body.operation;
        const write = await c.workspaceData.updateOne(
          { _id: 'studio', revision: w.revision },
          {
            $set: { data: w.data },
            $inc: { revision: 1 },
            $push: {
              replays: {
                actor: email,
                requestId: body.requestId,
                digest,
                result,
              },
            },
          },
          { session },
        );
        if (!write.matchedCount) reject('Refresh balances.', 409);
        await c.workspaceAudit.insertOne(
          {
            category: 'business',
            actor: email,
            action: 'billing.' + op.type,
            documentNumber: w.data.documents.find((doc) => doc.id === event.doc)
              ?.number,
            operationId: body.requestId,
            projectId: 'project' in op ? op.project : undefined,
            target: result.id || body.client,
            timestamp: new Date(),
            result: 'success',
          },
          { session },
        );
        return result;
      }),
    );
    res.json(result);
  });
  return router;
}

export { report } from './billingReport.js';

export { allocateInOrder, post } from './billingPosting.js';
