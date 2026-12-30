import { Router } from 'express';
import type { ClientSession, MongoClient } from 'mongodb';
import { z } from 'zod';
import { hasPermission } from '../iam/permissions.js';
import { customGrant } from '../iam/iamRecords.js';
import {
  blankWorkspace,
  WorkspaceError,
  phoneKey,
} from '../workspace/workspaceCommands.js';
import {
  outstanding,
  quoteTotal,
  toPaise,
  type StudioData,
} from '../workspace/workspaceModel.js';
import { report } from '../billing/billing.js';
import { describe, jobsFor } from '../editing/editing.js';
import type { StudioCollections } from '../../database/database.js';
import {
  identifier,
  directory,
  filter,
  profile,
  section,
} from './clientQuery.js';
import { summarizeClients } from './clientSummary.js';
import { belongs, paymentFields, clientAccount } from './clientAccount.js';

export function clientRoutes(c: StudioCollections, client: MongoClient) {
  const router = Router();
  router.use(async (req, res, next) => {
    const actor = res.locals.workspaceActor;
    const { role } = actor;
    if (role === 'custom') {
      const scope = customGrant(actor, 'clients')?.scope;
      const picker = req.path.replace(/\/$/, '') === '/options';
      const enquiries = customGrant(actor, 'enquiries');
      const estimates = customGrant(actor, 'estimates');
      const authoring =
        scope === 'all' &&
        estimates?.scope === 'all' &&
        estimates.details &&
        (estimates.create || estimates.revise);
      if (picker && req.method === 'POST' && authoring) {
        next();
        return;
      }
      const calendar = customGrant(actor, 'calendar');
      const pickingShootClient =
        scope === 'all' && calendar?.scope === 'all' && calendar.create;
      const delivery = customGrant(actor, 'delivery');
      const pickingEditingClient =
        scope === 'all' &&
        delivery?.scope === 'all' &&
        delivery.details &&
        delivery.create;
      const paymentGrant = customGrant(actor, 'payments');
      const paymentsPicker =
        picker &&
        req.query.purpose === 'payments' &&
        paymentGrant?.details &&
        paymentGrant.scope !== 'none';
      const detail =
        req.path === '/' || picker
          ? undefined
          : req.path.slice(1).replace(/\/$/, '');
      if (
        req.method !== 'GET' ||
        (!paymentsPicker && scope !== 'assigned' && scope !== 'all') ||
        (picker &&
          !authoring &&
          !pickingShootClient &&
          !pickingEditingClient &&
          !paymentsPicker &&
          !(
            scope === 'all' &&
            enquiries?.scope === 'all' &&
            enquiries.details &&
            enquiries.create
          )) ||
        (detail !== undefined && !identifier.safeParse(detail).success)
      )
        throw new WorkspaceError(403, 'Client directory access required.');
      const params =
        detail === undefined
          ? (picker
              ? directory.extend({
                  selected: identifier.optional(),
                  purpose: z.literal('payments').optional(),
                })
              : directory
            ).safeParse(req.query)
          : undefined;
      if (
        (params && !params.success) ||
        (detail && Object.keys(req.query).length)
      )
        throw new WorkspaceError(400, 'Check the directory filters.');
      const load = async (session?: ClientSession) => {
        if (session && c.pilotReaders)
          await c.pilotReaders.requireCaughtUp(session);
        const row = await c.workspaceData.findOne(
          { _id: 'studio' },
          {
            session,
            projection: {
              revision: 1,
              'data.clients.id': 1,
              'data.clients.name': 1,
              ...(scope === 'all' &&
                !paymentsPicker && {
                  'data.clients.phone': 1,
                  'data.clients.address': 1,
                }),
              'data.bookings.id': 1,
              'data.bookings.clientId': 1,
              'data.bookings.status': 1,
              ...(paymentsPicker &&
                paymentGrant.scope === 'own' && {
                  'data.payments.actor': 1,
                  'data.payments.clientId': 1,
                  'data.payments.bookingId': 1,
                }),
            },
          },
        );
        const assignments = (
          paymentsPicker
            ? paymentGrant.scope === 'assigned'
            : scope === 'assigned'
        )
          ? await c.workAssignments
              .find(
                {
                  memberId: actor.memberId,
                  'scope.kind': paymentsPicker
                    ? { $in: ['booking', 'editing'] }
                    : 'booking',
                  status: {
                    $in: ['Confirmed', 'In progress', 'Submitted', 'Completed'],
                  },
                },
                { session, projection: { scope: 1 } },
              )
              .toArray()
          : [];
        const projects = new Set(
          assignments
            .filter(({ scope }) => scope.kind === 'booking')
            .map((a) => a.scope.projectId),
        );
        const ids = new Set(
          (row?.data.bookings ?? [])
            .filter(
              (b) =>
                (paymentsPicker || b.status !== 'Cancelled') &&
                projects.has(b.id),
            )
            .map((b) => b.clientId),
        );
        if (paymentsPicker && paymentGrant.scope === 'assigned') {
          const editingIds = assignments
            .filter(({ scope }) => scope.kind === 'editing')
            .map(({ scope }) => scope.projectId);
          const jobs = await c.editingJobs
            .find(
              {
                _id: { $in: editingIds },
                bookingId: { $exists: false },
              },
              { session, projection: { clientId: 1 } },
            )
            .toArray();
          jobs.forEach(({ clientId }) => ids.add(clientId));
        }
        if (paymentsPicker && paymentGrant.scope === 'own') {
          const byBooking = new Map(
            (row?.data.bookings ?? []).map((b) => [b.id, b.clientId]),
          );
          for (const receipt of row?.data.payments ?? []) {
            const id = receipt.clientId ?? byBooking.get(receipt.bookingId);
            if (receipt.actor === actor.email && id) ids.add(id);
          }
        }
        const fullDirectory = paymentsPicker
          ? paymentGrant.scope === 'all'
          : scope === 'all';
        const contacts = (row?.data.clients ?? [])
          .filter((contact) => fullDirectory || ids.has(contact.id))
          .map(({ id, name, phone, address }) => ({
            id,
            name,
            ...(scope === 'all' && !paymentsPicker && { phone, address }),
          }));
        return { contacts, revision: row?.revision ?? 0 };
      };
      const { contacts, revision } = await client.withSession((session) =>
        session.withTransaction(() => load(session), {
          readConcern: { level: 'snapshot' },
        }),
      );
      res.set('Cache-Control', 'no-store');
      if (detail !== undefined) {
        const contact = contacts.find((row) => row.id === detail);
        if (!contact) throw new WorkspaceError(404, 'Client not found.');
        res.json({ revision, client: contact });
        return;
      }
      if (!params?.success) return;
      const { q, after, limit } = params.data;
      const selected =
        'selected' in params.data ? params.data.selected : undefined;
      const search = q.toLowerCase();
      const results = contacts
        .filter((row) =>
          [row.name, row.phone, row.address]
            .join(' ')
            .toLowerCase()
            .includes(search),
        )
        .sort(
          (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
        );
      const offset = after
        ? results.findIndex((row) => row.id === after) + 1
        : 0;
      if (after && !offset)
        throw new WorkspaceError(
          409,
          'Directory changed. Return to the first page.',
        );
      const items = results.slice(offset, offset + limit);
      res.json({
        revision,
        items,
        ...(picker &&
          typeof selected === 'string' && {
            selected: contacts.find((row) => row.id === selected),
          }),
        next: results.length > offset + limit ? items.at(-1)?.id : null,
      });
      return;
    }
    if (
      !hasPermission(role, 'clients.read') ||
      (req.path !== '/options' &&
        !['bookings.read', 'finance.read'].every((p) => hasPermission(role, p)))
    )
      throw new WorkspaceError(403, 'Client access required.');
    res.set('Cache-Control', 'no-store');
    next();
  });
  // Preserve the estimate builder's duplicate check without downloading contacts
  // or placing a new client's phone number in the query string.
  router.post('/options', async (req, res) => {
    const input = z
      .strictObject({
        phone: z.string().max(300),
        draftId: identifier.optional(),
      })
      .safeParse(req.body);
    if (!input.success)
      throw new WorkspaceError(400, 'Check the client details.');
    const phone = phoneKey(input.data.phone);
    const native = c.pilotReaders;
    const clients = native
      ? await native.transaction(async (session) => {
          await native.requireCaughtUp(session);
          return native.clientPhones(session);
        })
      : ((
          await c.workspaceData.findOne(
            { _id: 'studio' },
            { projection: { 'data.clients.id': 1, 'data.clients.phone': 1 } },
          )
        )?.data.clients ?? []);
    const selected = clients.find((x) => x.id === input.data.draftId);
    res.json({
      selected: selected?.id,
      duplicate:
        !selected &&
        !!phone &&
        clients.some((x) => phoneKey(x.phone) === phone),
    });
  });
  router.get(['/', '/options'], async (req, res) => {
    const picker = req.path === '/options';
    const input = directory
      .extend({ selected: identifier.optional() })
      .safeParse(req.query);
    if (!input.success)
      throw new WorkspaceError(400, 'Check the directory filters.');
    const { q, after, limit, selected } = input.data;
    const matches = q
      ? filter('$data.clients', {
          $regexMatch: {
            input: {
              $concat: [
                '$$row.name',
                ...(picker ? [' ', { $ifNull: ['$$row.couple', ''] }] : []),
                ' ',
                { $ifNull: ['$$row.phone', ''] },
                ' ',
                { $ifNull: ['$$row.address', ''] },
              ],
            },
            regex: { $literal: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') },
            options: 'i',
          },
        })
      : '$data.clients';
    const native = c.pilotReaders;
    const load = async (session?: ClientSession) => {
      if (native && session) await native.requireCaughtUp(session);
      const page =
        native && session
          ? await native.selectClients({ q, after, limit, picker }, session)
          : undefined;
      const chosen =
        native && session && picker && selected
          ? await native.client(selected, session)
          : undefined;
      const row = await c.workspaceData
        .aggregate<
          Pick<StudioData, 'clients' | 'bookings' | 'payments'> & {
            revision: number;
            more: boolean;
            offset: number;
            chosen?: StudioData['clients'];
          }
        >(
          [
            { $match: { _id: 'studio' } },
            {
              $project: {
                revision: 1,
                ...(picker
                  ? {
                      chosen: page
                        ? { $literal: chosen ? [chosen] : [] }
                        : selected
                          ? filter('$data.clients', {
                              $eq: ['$$row.id', selected],
                            })
                          : { $literal: [] },
                    }
                  : {
                      'data.bookings.id': 1,
                      'data.bookings.clientId': 1,
                      'data.bookings.total': 1,
                      'data.bookings.status': 1,
                      'data.payments.bookingId': 1,
                      'data.payments.amount': 1,
                      'data.payments.splits.project': 1,
                      'data.payments.splits.paise': 1,
                    }),
                clients: page
                  ? { $literal: page.clients }
                  : {
                      $sortArray: {
                        input: matches,
                        sortBy: { name: 1, id: 1 },
                      },
                    },
              },
            },
            {
              $set: {
                offset: page
                  ? { $literal: 0 }
                  : after
                    ? { $add: [{ $indexOfArray: ['$clients.id', after] }, 1] }
                    : { $literal: 0 },
              },
            },
            {
              $set: {
                more: page
                  ? { $literal: page.more }
                  : {
                      $gt: [
                        { $size: '$clients' },
                        { $add: ['$offset', limit] },
                      ],
                    },
                clients: { $slice: ['$clients', '$offset', limit] },
              },
            },
            ...(picker
              ? [
                  {
                    $project: {
                      _id: 0,
                      offset: 1,
                      more: 1,
                      'clients.id': 1,
                      'clients.name': 1,
                      'clients.phone': 1,
                      'clients.couple': 1,
                      'clients.address': 1,
                      'chosen.id': 1,
                      'chosen.name': 1,
                      'chosen.phone': 1,
                      'chosen.couple': 1,
                      'chosen.address': 1,
                    },
                  },
                ]
              : [
                  {
                    $set: {
                      bookings: filter('$data.bookings', {
                        $in: ['$$row.clientId', '$clients.id'],
                      }),
                    },
                  },
                  {
                    $project: {
                      _id: 0,
                      revision: 1,
                      more: 1,
                      offset: 1,
                      'clients.id': 1,
                      'clients.name': 1,
                      'clients.phone': 1,
                      'clients.address': 1,
                      bookings: 1,
                      payments: filter('$data.payments', {
                        $or: [
                          { $in: ['$$row.bookingId', '$bookings.id'] },
                          {
                            $gt: [
                              {
                                $size: {
                                  $setIntersection: [
                                    { $ifNull: ['$$row.splits.project', []] },
                                    '$bookings.id',
                                  ],
                                },
                              },
                              0,
                            ],
                          },
                        ],
                      }),
                    },
                  },
                ]),
          ],
          { session },
        )
        .next();
      return native && session && page && row
        ? {
            ...row,
            offset: after ? 1 : 0,
            revision: await native.authoritativeRevision(session, row.revision),
          }
        : row;
    };
    const row = native ? await native.transaction(load) : await load();
    if (after && !row?.offset)
      throw new WorkspaceError(
        409,
        'Directory changed. Return to the first page.',
      );
    if (picker) {
      const items = row?.clients ?? [];
      res.json({
        items,
        selected: row?.chosen?.[0],
        next: row?.more ? items.at(-1)?.id : null,
      });
      return;
    }
    const items = row ? summarizeClients(row) : [];
    res.json({
      revision: row?.revision ?? 0,
      items,
      next: row?.more ? items.at(-1)?.id : null,
    });
  });

  router.get('/:id', async (req, res) => {
    const role = res.locals.workspaceActor.role;
    if (
      !['estimates.read', 'delivery.read', 'documents.read'].every((p) =>
        hasPermission(role, p),
      )
    )
      throw new WorkspaceError(403, 'Client profile access required.');
    const input = profile.safeParse(req.query);
    const id = req.params.id;
    if (!input.success || !identifier.safeParse(id).success)
      throw new WorkspaceError(400, 'Check the client and history filters.');
    const query = input.data;
    const result = await client.withSession((session) =>
      session.withTransaction(
        async () => {
          const native = c.pilotReaders;
          if (native) await native.requireCaughtUp(session);
          const entry = native ? await native.client(id, session) : undefined;
          if (native && !entry)
            throw new WorkspaceError(404, 'Client not found.');
          const row = await c.workspaceData
            .aggregate<StudioData & { revision: number }>(
              [
                {
                  $match: {
                    _id: 'studio',
                    ...(!native && { 'data.clients.id': id }),
                  },
                },
                {
                  $project: {
                    revision: 1,
                    clients: native
                      ? { $literal: [entry] }
                      : filter('$data.clients', { $eq: ['$$row.id', id] }),
                    bookings: filter('$data.bookings', belongs(id)),
                    quotes: filter('$data.quotes', belongs(id)),
                    finance: filter('$data.finance', {
                      $eq: ['$$row.client', id],
                    }),
                    payments: '$data.payments',
                    documents: '$data.documents',
                  },
                },
                {
                  $set: {
                    // The estimate row uses the latest price. Editing may still
                    // reference the accepted version when it is older.
                    quotes: {
                      $map: {
                        input: '$quotes',
                        as: 'quote',
                        in: {
                          id: '$$quote.id',
                          accepted: '$$quote.accepted',
                          versions: {
                            $filter: {
                              input: '$$quote.versions',
                              as: 'version',
                              cond: {
                                $in: [
                                  '$$version.number',
                                  [
                                    '$$quote.accepted',
                                    {
                                      $arrayElemAt: [
                                        '$$quote.versions.number',
                                        -1,
                                      ],
                                    },
                                  ],
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                    payments: filter('$payments', {
                      $eq: [
                        {
                          $ifNull: [
                            '$$row.clientId',
                            {
                              $cond: [
                                { $in: ['$$row.bookingId', '$bookings.id'] },
                                id,
                                null,
                              ],
                            },
                          ],
                        },
                        id,
                      ],
                    }),
                  },
                },
                {
                  $set: {
                    documents: filter('$documents', {
                      $or: [
                        { $in: ['$$row.id', '$bookings.orderId'] },
                        { $in: ['$$row.id', '$payments.receiptId'] },
                        {
                          $and: [
                            { $eq: ['$$row.kind', 'Final Bill'] },
                            { $eq: ['$$row.client.id', id] },
                          ],
                        },
                      ],
                    }),
                  },
                },
                {
                  $project: {
                    _id: 0,
                    revision: 1,
                    'clients.id': 1,
                    'clients.name': 1,
                    'clients.phone': 1,
                    'clients.address': 1,
                    'clients.couple': 1,
                    'bookings.id': 1,
                    'bookings.clientId': 1,
                    'bookings.date': 1,
                    'bookings.status': 1,
                    'bookings.orderId': 1,
                    'bookings.estimateId': 1,
                    'bookings.total': 1,
                    'bookings.version': 1,
                    'bookings.acceptedOn': 1,
                    'bookings.events.name': 1,
                    'bookings.events.date': 1,
                    'bookings.deliverables.id': 1,
                    'bookings.deliverables.name': 1,
                    'bookings.deliverables.stage': 1,
                    'bookings.deliverables.due': 1,
                    'bookings.milestones.id': 1,
                    'bookings.milestones.label': 1,
                    'bookings.milestones.amount': 1,
                    'bookings.milestones.due': 1,
                    'bookings.milestones.rule': 1,
                    'quotes.id': 1,
                    'quotes.accepted': 1,
                    'quotes.versions.number': 1,
                    'quotes.versions.price': 1,
                    'quotes.versions.extras': 1,
                    'quotes.versions.discount': 1,
                    'quotes.versions.deliverableSelections.id': 1,
                    'quotes.versions.deliverableSelections.kind': 1,
                    'quotes.versions.deliverableSelections.quantity': 1,
                    'quotes.versions.deliverableSelections.photoCount': 1,
                    ...paymentFields,
                    'payments.id': 1,
                    'payments.clientId': 1,
                    'payments.reference': 1,
                    'payments.receiptId': 1,
                    'payments.kind': 1,
                    'payments.reverses': 1,
                    'payments.milestoneId': 1,
                    'payments.splits.milestone': 1,
                    'payments.reservedFor': 1,
                    'payments.mode': 1,
                    'payments.note': 1,
                    'payments.date': 1,
                    'finance.type': 1,
                    'finance.actor': 1,
                    'finance.at': 1,
                    'finance.reason': 1,
                    'finance.client': 1,
                    'finance.doc': 1,
                    'finance.project': 1,
                    'finance.lines.rate': 1,
                    'finance.lines.units': 1,
                    'finance.splits.project': 1,
                    'finance.paise': 1,
                    'documents.id': 1,
                    'documents.kind': 1,
                    'documents.number': 1,
                    'documents.client.id': 1,
                    'documents.bookingId': 1,
                    'documents.jobId': 1,
                    'documents.date': 1,
                    'documents.total': 1,
                  },
                },
              ],
              { session },
            )
            .next();
          if (!row?.clients.length)
            throw new WorkspaceError(404, 'Client not found.');
          if (native)
            row.revision = await native.authoritativeRevision(
              session,
              row.revision,
            );
          const data = { ...blankWorkspace(), ...row };
          const stored = await c.editingJobs
            .find(
              { clientId: id },
              {
                session,
                projection: {
                  ref: 1,
                  clientId: 1,
                  bookingId: 1,
                  name: 1,
                  amount: 1,
                  state: 1,
                  created: 1,
                  'outputs.name': 1,
                  'outputs.id': 1,
                  'outputs.quantity': 1,
                  'outputs.unit': 1,
                  'outputs.files.kind': 1,
                  'outputs.batches.stage': 1,
                  'outputs.batches.quantity': 1,
                  'outputs.legacy.stage': 1,
                },
              },
            )
            .toArray();
          const ledger = report(
            data,
            stored.map((j) => ({ ...j, history: [] })),
          );
          if (query.credits)
            return {
              payments: ledger.payments
                .filter((p) => p.client === id && p.available > 0)
                .map(({ id, client, number, available }) => ({
                  id,
                  client,
                  number,
                  available,
                })),
            };
          const account = clientAccount(ledger, query, id, row.clients[0].name);
          if (query.exportPage)
            return {
              revision: row.revision,
              items: account.payments.map(
                ({ date, kind, number, mode, visiblePaise }) => ({
                  date,
                  kind,
                  number,
                  mode,
                  visiblePaise,
                }),
              ),
              total: account.counts.payments,
            };
          if (query.projectPage)
            return {
              revision: row.revision,
              items: account.projects,
              total: account.counts.projects,
            };
          const jobs = jobsFor(data, stored).sort(
            (a, b) =>
              b.created.localeCompare(a.created) || a._id.localeCompare(b._id),
          );
          const recent = section(jobs, query.jobs);
          const tasks = recent.length
            ? await c.workAssignments
                .find(
                  {
                    'scope.kind': 'editing',
                    'scope.projectId': { $in: recent.map((j) => j._id) },
                  },
                  {
                    session,
                    projection: {
                      'scope.kind': 1,
                      'scope.projectId': 1,
                      'scope.eventId': 1,
                      status: 1,
                      'editing.quantity': 1,
                      'editing.accepted': 1,
                      'editing.batch': 1,
                    },
                  },
                )
                .toArray()
            : [];
          const { name, phone, couple, address } = row.clients[0];
          return {
            client: { id, name, phone, couple, address },
            account,
            revision: row.revision,
            jobs: {
              total: jobs.length,
              items: recent.map((j) => ({
                id: j._id,
                ref: j.ref,
                name: j.name,
                scope: j.outputs.map((o) => o.name),
                stage: describe(j, data, tasks).stage,
              })),
            },
            counts: {
              bookings: row.bookings.length,
              estimates: row.quotes.length,
            },
            bookings: section(row.bookings, query.bookings).map((b) => ({
              id: b.id,
              status: b.status,
              name: b.events[0]?.name,
              dates: b.events.map((e) => e.date),
              balancePaise: toPaise(outstanding(data, b)),
            })),
            estimates: section(row.quotes, query.estimates).map((q) => ({
              id: q.id,
              accepted: !!q.accepted,
              totalPaise: toPaise(quoteTotal(q.versions.at(-1)!)),
            })),
          };
        },
        { readConcern: { level: 'snapshot' } },
      ),
    );
    res.json(result);
  });
  return router;
}

export { summarizeClients } from './clientSummary.js';
