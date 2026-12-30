import { Router } from 'express';
import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';
import { WorkspaceError, blankWorkspace } from '../workspace/workspaceCommands.js';
import { splits } from '../workspace/workspaceModel.js';
import { type CustomAccess, scopes, modules } from './permissionGrants.js';

type Actor = {
  email: string;
  accountId: string;
  memberId: string;
  access: CustomAccess;
};

type Row = {
  id: string;
  title: string;
  status?: string;
  date?: string;
  amountPaise?: number;
};

const workStatuses = [
  'Confirmed',
  'In progress',
  'Submitted',
  'Completed',
] as const;

async function scopedRows(
  c: StudioCollections,
  actor: Actor,
  key: string,
  scope: z.infer<typeof scopes>,
): Promise<Row[]> {
  const all = scope === 'all';
  const own = scope === 'own';
  if (key === 'team-payments') {
    const entries = await c.teamLedger
      .find(
        {
          ...(own ? { member: actor.memberId } : {}),
          $or: [
            { 'op.type': 'pay' },
            {
              'op.type': 'reverse',
              'op.kind': { $in: ['Correction', 'Refund'] },
            },
          ],
        },
        {
          projection: {
            _id: 1,
            at: 1,
            'op.type': 1,
            'op.date': 1,
            'op.amount': 1,
            'op.kind': 1,
          },
        },
      )
      .toArray();
    return entries.flatMap(({ _id, at, op }) => {
      if (op.type === 'pay')
        return [
          {
            id: _id,
            title: 'Team payment',
            date: op.date,
            amountPaise: op.amount,
          },
        ];
      if (op.type === 'reverse')
        return [
          {
            id: _id,
            title: op.kind,
            date: at.slice(0, 10),
            amountPaise: -op.amount,
          },
        ];
      return [];
    });
  }
  const assignments = await c.workAssignments
    .find(
      all && key === 'assignments'
        ? {}
        : { memberId: actor.memberId, status: { $in: workStatuses } },
      { projection: { _id: 1, project: 1, scope: 1, status: 1 } },
    )
    .toArray();
  if (key === 'assignments')
    return assignments.map(({ _id, project, status }) => ({
      id: _id,
      title: project,
      status,
    }));

  if (key === 'members') {
    const members = await c.teamMembers
      .find(own ? { _id: actor.memberId } : {}, {
        projection: { _id: 1, name: 1, active: 1 },
      })
      .toArray();
    return members.map(({ _id, name, active }) => ({
      id: _id,
      title: name,
      status: active ? 'Active' : 'Inactive',
    }));
  }

  const ids = new Set(
    assignments
      .filter((assignment) => assignment.scope.kind === 'booking')
      .map((assignment) => assignment.scope.projectId),
  );
  const events = new Set(
    assignments.map((assignment) =>
      JSON.stringify([
        assignment.scope.kind,
        assignment.scope.projectId,
        assignment.scope.eventId ??
          (assignment.scope.kind === 'shoot'
            ? assignment.scope.projectId
            : null),
      ]),
    ),
  );
  if (key === 'delivery') {
    const editingIds = assignments
      .filter((entry) => entry.scope.kind === 'editing')
      .map((entry) => entry.scope.projectId);
    const jobs = await c.editingJobs
      .find(all ? {} : { _id: { $in: editingIds } }, {
        projection: { _id: 1, name: 1, due: 1, state: 1 },
      })
      .toArray();
    return jobs.map(({ _id, name, due, state }) => ({
      id: _id,
      title: name,
      date: due,
      status: state,
    }));
  }

  const data =
    (await c.workspaceData.findOne({ _id: 'studio' }))?.data ??
    blankWorkspace();
  const bookings = data.bookings.filter(
    (booking) => all || ids.has(booking.id),
  );
  const bookingIds = new Set(bookings.map((booking) => booking.id));
  const estimateIds = new Set(bookings.map((booking) => booking.estimateId));
  const clientIds = new Set(bookings.map((booking) => booking.clientId));
  switch (key) {
    case 'clients':
      return data.clients
        .filter((client) => all || clientIds.has(client.id))
        .map(({ id, name }) => ({ id, title: name }));
    case 'enquiries':
      return data.leads
        .filter(
          (lead) =>
            all || (lead.estimateId && estimateIds.has(lead.estimateId)),
        )
        .map(({ id, source, followup }) => ({
          id,
          title: source,
          date: followup,
        }));
    case 'estimates':
      return data.quotes
        .filter((estimate) => all || estimateIds.has(estimate.id))
        .map(({ id, number, accepted }) => ({
          id,
          title: number || 'Estimate',
          status: accepted ? 'Accepted' : 'Open',
        }));
    case 'bookings':
      return bookings.map(({ id, date, status }) => ({
        id,
        title: 'Booking ' + id,
        date,
        status,
      }));
    case 'calendar':
      return [
        ...data.shoots.filter(
          (shoot) =>
            all || events.has(JSON.stringify(['shoot', shoot.id, shoot.id])),
        ),
        ...bookings.flatMap((booking) =>
          booking.events.filter(
            (event) =>
              all ||
              events.has(JSON.stringify(['booking', booking.id, event.id])),
          ),
        ),
      ].map(({ id, name, date }) => ({ id, title: name, date }));
    case 'payments':
      return data.payments.flatMap((payment) => {
        if (
          own &&
          payment.actor !== actor.accountId &&
          payment.actor !== actor.email
        )
          return [];
        const allocations = splits(payment);
        if (all || own)
          return [
            {
              id: payment.id,
              title: payment.kind,
              date: payment.date,
              amountPaise: Math.round(payment.amount * 100),
            },
          ];
        const visible = allocations.filter((allocation) =>
          bookingIds.has(allocation.project),
        );
        return visible.length
          ? [
              {
                id: payment.id,
                title: payment.kind,
                date: payment.date,
                amountPaise: visible.reduce(
                  (sum, allocation) => sum + allocation.paise,
                  0,
                ),
              },
            ]
          : [];
      });
    case 'documents':
      return data.documents
        .filter(
          (doc) =>
            all ||
            (doc.bookingId
              ? bookingIds.has(doc.bookingId)
              : !!doc.estimateId && estimateIds.has(doc.estimateId)),
        )
        .map(({ id, number, kind, date }) => ({
          id,
          title: number,
          status: kind,
          date,
        }));
    case 'expenses':
      return data.expenses
        .filter((expense) => all || bookingIds.has(expense.bookingId))
        .map(({ id, category, total, date }) => ({
          id,
          title: category,
          amountPaise: Math.round(total * 100),
          date,
        }));
    default:
      return [];
  }
}

export function scopedRecordRoutes(c: StudioCollections) {
  const router = Router();
  router.get('/:module', async (req, res) => {
    const key = req.params.module;
    const actor: Actor | undefined = res.locals.workspaceActor;
    const grant =
      modules.has(key) &&
      !['dashboard', 'activity-log', 'profit-loss', 'media'].includes(key) &&
      actor?.access &&
      Object.hasOwn(actor.access.grants, key)
        ? actor.access.grants[key]
        : undefined;
    if (!actor || !grant || grant.scope === 'none')
      throw new WorkspaceError(
        403,
        'This module is unavailable to your account.',
      );
    const input = z
      .strictObject({
        id: z.string().max(150).optional(),
        q: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        export: z.literal('1').optional(),
      })
      .safeParse(req.query);
    if (!input.success)
      throw new WorkspaceError(422, 'Check the search and page.');
    if (input.data.export && !grant.export)
      throw new WorkspaceError(403, 'Your role cannot export these records.');
    const rows = await scopedRows(c, actor, key, grant.scope);
    const { id, page, q = '' } = input.data;
    const search = q.toLowerCase();
    const filtered = rows.filter(
      (row) =>
        (!id || row.id === id) &&
        (!search || row.title.toLowerCase().includes(search)),
    );
    if (id && !filtered.length)
      throw new WorkspaceError(404, 'Record not found.');
    res.set('Cache-Control', 'private, no-store');
    if (input.data.export) {
      res.attachment(key + '.json').json(filtered);
      return;
    }
    res.json({
      items: filtered.slice((page - 1) * 30, page * 30),
      total: filtered.length,
    });
  });
  router.use(
    (
      error: unknown,
      _req: import('express').Request,
      res: import('express').Response,
      next: import('express').NextFunction,
    ) => {
      if (error instanceof WorkspaceError) {
        res
          .set('Cache-Control', 'private, no-store')
          .status(error.status)
          .json({ message: error.message });
        return;
      }
      next(error);
    },
  );
  return router;
}

export { permissionInventory } from './permissionInventory.js';

export { permissionSchema, authorize, type CustomAccess, customGrant } from './permissionGrants.js';
