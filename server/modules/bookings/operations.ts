import { defaultBusinessContact } from '../enquiries/businessContact.js';
import type { ClientSession, MongoClient } from 'mongodb';
import { Router } from 'express';
import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';
import { hasPermission } from '../iam/permissions.js';
import { customGrant } from '../iam/iamRecords.js';
import {
  blankWorkspace,
  WorkspaceError,
} from '../workspace/workspaceCommands.js';
import {
  allShoots,
  dateLabel,
  overlap,
  splits,
  toPaise,
  type StudioData,
  type Shoot,
} from '../workspace/workspaceModel.js';

function fields(path: string, names: string) {
  return Object.fromEntries(
    names.split(' ').map((k) => ['data.' + path + '.' + k, 1]),
  );
}
const eventFields = 'id name date start end endDate';
const team = fields('settings.team', 'id name role inactive manualOnly');
const payments = fields('payments', 'bookingId milestoneId amount splits date');
const clients = fields('clients', 'id name');
const numbers = fields('documents', 'id number');
const totals = (data: StudioData) => {
  const paid = new Map<string, number>();
  for (const p of data.payments)
    for (const s of splits(p)) {
      for (const key of [s.project, s.project + '/' + s.milestone])
        paid.set(key, (paid.get(key) ?? 0) + s.paise);
    }
  return paid;
};
export function overview(data: StudioData, day: string) {
  const paid = totals(data);
  const booked = new Set(
    data.quotes.filter((q) => q.bookingId).map((q) => q.id),
  );
  const due = data.leads
    .filter(
      (l) => l.followup <= day && !(l.estimateId && booked.has(l.estimateId)),
    )
    .sort((a, b) => a.followup.localeCompare(b.followup));
  const shoots = allShoots(data)
    .filter((s) => s.date >= day)
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const balances = data.bookings
    .filter((b) => b.status !== 'Cancelled')
    .map(({ id, orderId, clientId, total }) => ({
      id,
      orderId,
      clientId,
      duePaise: toPaise(total) - (paid.get(id) ?? 0),
    }));
  const bookings = balances
    .filter((b) => b.duePaise > 0)
    .sort((a, b) => b.duePaise - a.duePaise)
    .slice(0, 3);
  const leads = due.slice(0, 5).map(({ id, clientId, source, followup }) => ({
    id,
    clientId,
    source,
    followup,
  }));
  return {
    metrics: {
      shoots: shoots.length,
      due: due.length,
      balances: balances.reduce((a, b) => a + b.duePaise, 0) / 100,
      received:
        data.payments.reduce(
          (a, p) =>
            a + (p.date.startsWith(day.slice(0, 7)) ? toPaise(p.amount) : 0),
          0,
        ) / 100,
    },
    shoots: shoots.slice(0, 3).map(({ id, name, date, start, venue }) => ({
      id,
      name,
      date,
      start,
      venue,
    })),
    leads,
    bookings,
    clients: data.clients
      .filter((c) => [...leads, ...bookings].some((x) => x.clientId === c.id))
      .map(({ id, name }) => ({ id, name })),
    documents: data.documents
      .filter((d) => bookings.some((b) => b.orderId === d.id))
      .map(({ id, number }) => ({ id, number })),
  };
}
export function operationsRoutes(c: StudioCollections, client: MongoClient) {
  const router = Router();
  router.get('/:module', async (req, res) => {
    const actor = res.locals.workspaceActor;
    const { role } = actor;
    const module = req.params.module;
    const permissions: Record<string, string[]> = {
      calendar: ['calendar', 'bookings', 'clients', 'finance'],
      dashboard: ['bookings', 'clients', 'calendar', 'enquiries', 'finance'],
      assignments: ['assignments', 'bookings', 'clients'],
      delivery: ['delivery', 'clients', 'members'],
      inventory: [],
      projects: ['assignments', 'clients', 'bookings'],
    };
    const custom = role === 'custom';
    const scopedGrant = customGrant(actor, module);
    const scopedAssignments =
      custom &&
      ['projects', 'assignments'].includes(module) &&
      customGrant(actor, 'assignments')?.scope === 'all' &&
      customGrant(actor, 'assignments')?.details;
    const scopedDelivery =
      custom &&
      module === 'delivery' &&
      scopedGrant?.scope === 'all' &&
      scopedGrant.details;
    if (
      custom
        ? !scopedAssignments &&
          !scopedDelivery &&
          (!['calendar', 'dashboard'].includes(module) ||
            !['assigned', 'all'].includes(scopedGrant?.scope ?? '') ||
            !actor.memberId)
        : !Object.hasOwn(permissions, module) ||
          !permissions[module].every((k) => hasPermission(role, k + '.read')) ||
          (module === 'inventory' && role !== 'owner')
    )
      throw new WorkspaceError(403, 'Access denied.');
    const parsed = z
      .strictObject({
        booking: z
          .string()
          .regex(/^[\w-]{1,160}$/)
          .optional(),
        page: z.coerce.number().int().min(1).max(100000).default(1),
        q: z.string().max(200).default(''),
        active: z.literal('1').optional(),
        month: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .optional(),
        id: z
          .string()
          .regex(/^[\w-]{1,160}$/)
          .optional(),
      })
      .safeParse(req.query);
    if (!parsed.success) throw new WorkspaceError(400, 'Invalid filters.');
    const { month, id } = parsed.data;
    if (module === 'calendar' && !!month === !!id)
      throw new WorkspaceError(400, 'Choose a month or a shoot.');
    const read = async (
      projection: Record<string, number>,
      session?: ClientSession,
    ) => {
      const row = await c.workspaceData.findOne(
        { _id: 'studio' },
        { projection: { revision: 1, ...projection }, session },
      );
      return {
        data: row?.data ?? blankWorkspace(),
        revision: row?.revision ?? 0,
      };
    };
    res.set('Cache-Control', 'no-store');
    if (custom && !scopedAssignments && !scopedDelivery) {
      const dashboard = module === 'dashboard';
      if (dashboard && Object.keys(req.query).length)
        throw new WorkspaceError(400, 'This overview does not accept filters.');
      const canRelease =
        !dashboard &&
        !!id &&
        scopedGrant?.scope === 'all' &&
        scopedGrant.release;
      const canCreate =
        !dashboard &&
        scopedGrant?.scope === 'all' &&
        scopedGrant.create &&
        customGrant(actor, 'clients')?.scope === 'all';
      const today = new Date().toLocaleDateString('en-CA', {
        timeZone: 'Asia/Kolkata',
      });
      const calendarFields = eventFields + (dashboard ? '' : ' venue coverage');
      const { data, revision, assignments } = await client.withSession(
        (session) =>
          session.withTransaction(
            async () => {
              const snapshot = await read(
                {
                  ...fields(
                    'shoots',
                    calendarFields + (canRelease ? ' crew' : ''),
                  ),
                  ...(canRelease ? team : {}),
                  ...(canCreate ? fields('clients', 'id') : {}),
                  ...fields('bookings', 'id status'),
                  ...fields('bookings.events', calendarFields),
                },
                session,
              );
              const assignments =
                scopedGrant?.scope === 'assigned'
                  ? await c.workAssignments
                      .find(
                        {
                          memberId: actor.memberId,
                          ...(dashboard && {
                            'scope.projectId': {
                              $in: [
                                ...snapshot.data.shoots
                                  .filter((e) => e.date >= today)
                                  .map((e) => e.id),
                                ...snapshot.data.bookings
                                  .filter(
                                    (b) =>
                                      b.status !== 'Cancelled' &&
                                      b.events.some((e) => e.date >= today),
                                  )
                                  .map((b) => b.id),
                              ],
                            },
                          }),
                          'scope.kind': { $in: ['booking', 'shoot'] },
                          status: {
                            $in: [
                              'Confirmed',
                              'In progress',
                              'Submitted',
                              'Completed',
                            ],
                          },
                        },
                        {
                          session,
                          projection: { scope: 1, 'intervals.eventId': 1 },
                        },
                      )
                      .toArray()
                  : [];
              return { ...snapshot, assignments };
            },
            { readConcern: { level: 'snapshot' } },
          ),
      );
      const key = (kind: string, project: string, event: string) =>
        JSON.stringify([kind, project, event]);
      const authorized = new Set(
        assignments.flatMap(({ scope, intervals }) =>
          scope.kind === 'shoot'
            ? [key('shoot', scope.projectId, scope.projectId)]
            : (scope.eventId
                ? [scope.eventId]
                : (intervals ?? []).map((interval) => interval.eventId)
              ).map((event) => key('booking', scope.projectId, event)),
        ),
      );
      const show = (e: Shoot, kind: string, project: string) =>
        (scopedGrant?.scope === 'all' ||
          authorized.has(key(kind, project, e.id))) &&
        (dashboard
          ? !!e.date && e.date >= today
          : id
            ? e.id === id
            : !!e.date &&
              e.date.slice(0, 7) <= month! &&
              (e.endDate || e.date).slice(0, 7) >= month!);
      const safeEvent = (event: Shoot) => ({
        ...event,
        coverage: event.coverage ?? [],
        crew: [],
        clientId: '',
      });
      const shoots = data.shoots
        .filter((e) => show(e, 'shoot', e.id))
        .map((event) => ({
          ...safeEvent(event),
          ...(canRelease && { crew: event.crew ?? [] }),
        }));
      const bookings = data.bookings.flatMap((b) => {
        if (b.status === 'Cancelled') return [];
        const events = b.events
          .filter((e) => show(e, 'booking', b.id))
          .map(safeEvent);
        return events.length
          ? [{ id: b.id, status: b.status, events, milestones: [] }]
          : [];
      });
      if (dashboard) {
        const upcoming = [
          ...shoots,
          ...bookings.flatMap((booking) => booking.events),
        ].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
        const enquiry = customGrant(actor, 'enquiries');
        const canCountFollowups =
          scopedGrant?.scope === 'all' &&
          enquiry?.scope === 'all' &&
          enquiry.details;
        const due = canCountFollowups
          ? await read({
              ...fields('leads', 'followup estimateId'),
              ...fields('quotes', 'id bookingId'),
            })
          : undefined;
        const booked = new Set(
          due?.data.quotes
            ?.filter((quote) => quote.bookingId)
            .map((quote) => quote.id),
        );
        const followups = due?.data.leads?.filter(
          (lead) =>
            lead.followup &&
            lead.followup <= today &&
            !booked.has(lead.estimateId ?? ''),
        ).length;
        res.json({
          revision,
          data: {
            shoots: upcoming.slice(0, 3).map(({ id, name, date, start }) => ({
              id,
              name,
              date,
              start,
            })),
            metrics: {
              shoots: upcoming.length,
              ...(followups !== undefined && { due: followups }),
            },
          },
        });
        return;
      }
      if (id && !shoots.length && !bookings.length)
        throw new WorkspaceError(404, 'Shoot not found.');
      res.json({
        revision,
        data: {
          settings: {
            team: canRelease
              ? (data.settings?.team ?? []).filter((member) =>
                  shoots.some((shoot) => shoot.crew.includes(member.name)),
                )
              : [],
          },
          ...(canCreate && { hasClients: !!data.clients?.length }),
          shoots,
          bookings,
          clients: [],
          conflicts: [],
        },
      });
      return;
    }
    if (module === 'inventory') {
      const { data, revision } = await read({ 'data.settings': 1 });
      const settings = { ...data.settings };
      if (role === 'owner') settings.businessContact ??= defaultBusinessContact;
      else {
        delete settings.businessContact;
        delete settings.businessProfile;
      }
      res.json({
        revision,
        capabilities: { centralizedBusinessSettings: true },
        data: { settings },
      });
      return;
    }
    if (module === 'dashboard') {
      const event = 'id name date start venue';
      const { data, revision } = await read({
        ...clients,
        ...numbers,
        ...payments,
        ...fields('leads', 'id source clientId followup estimateId'),
        ...fields('quotes', 'id bookingId'),
        ...fields('bookings', 'id total status clientId orderId'),
        ...fields('bookings.events', event),
        ...fields('shoots', event),
      });
      res.json({
        revision,
        data: overview(
          data,
          new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
        ),
      });
      return;
    }
    if (module === 'delivery') {
      const { booking } = parsed.data;
      const clientAccess =
        !custom || customGrant(actor, 'clients')?.scope === 'all';
      const [row] = await c.workspaceData
        .aggregate([
          { $match: { _id: 'studio' } },
          {
            $project: {
              revision: 1,
              ...team,
              hasClients: {
                $gt: [{ $size: { $ifNull: ['$data.clients', []] } }, 0],
              },
              selected: id
                ? {
                    $filter: {
                      input: '$data.clients',
                      as: 'c',
                      cond: { $eq: ['$$c.id', id] },
                    },
                  }
                : { $literal: [] },
              linked:
                booking && !custom
                  ? {
                      $filter: {
                        input: '$data.bookings',
                        as: 'b',
                        cond: { $eq: ['$$b.id', booking] },
                      },
                    }
                  : { $literal: [] },
            },
          },
          {
            $project: {
              revision: 1,
              'data.settings.team': 1,
              hasClients: 1,
              'selected.id': 1,
              'selected.name': 1,
              'linked.id': 1,
              'linked.events.name': 1,
            },
          },
        ])
        .toArray();
      res.json({
        revision: row?.revision ?? 0,
        data: {
          settings: { team: row?.data?.settings?.team ?? [] },
          hasClients: clientAccess && (row?.hasClients ?? false),
          clients: clientAccess ? (row?.selected ?? []) : [],
          bookings: row?.linked ?? [],
        },
      });
      return;
    }
    if (module === 'assignments' && !id) {
      // Ordinary intervals already carry their schedule. Only legacy one-sided
      // times need live display fields when the interval reserves a whole day.
      const partial = (input: string) => ({
        $filter: {
          input: { $ifNull: [input, []] },
          as: 'event',
          cond: {
            $ne: [
              { $ne: [{ $ifNull: ['$$event.start', ''] }, ''] },
              { $ne: [{ $ifNull: ['$$event.end', ''] }, ''] },
            ],
          },
        },
      });
      const [row] = await c.workspaceData
        .aggregate([
          { $match: { _id: 'studio' } },
          {
            $project: {
              revision: 1,
              ...team,
              shoots: partial('$data.shoots'),
              bookings: {
                $map: {
                  input: '$data.bookings',
                  as: 'booking',
                  in: {
                    id: '$$booking.id',
                    events: partial('$$booking.events'),
                  },
                },
              },
            },
          },
          {
            $project: {
              revision: 1,
              'data.settings.team': 1,
              shoots: 1,
              bookings: {
                $filter: {
                  input: '$bookings',
                  as: 'b',
                  cond: { $gt: [{ $size: '$$b.events' }, 0] },
                },
              },
            },
          },
          {
            $project: {
              revision: 1,
              'data.settings.team': 1,
              'bookings.id': 1,
              ...Object.fromEntries(
                eventFields.split(' ').flatMap((k) => [
                  ['bookings.events.' + k, 1],
                  ['shoots.' + k, 1],
                ]),
              ),
            },
          },
        ])
        .toArray();
      res.json({
        revision: row?.revision ?? 0,
        data: {
          settings: { team: row?.data?.settings?.team ?? [] },
          bookings: row?.bookings ?? [],
          shoots: row?.shoots ?? [],
        },
      });
      return;
    }
    if (module === 'assignments' || module === 'projects') {
      const event = eventFields + ' clientId crewRequirements coverage venue';
      const { data, revision } = await read({
        ...team,
        ...clients,
        ...numbers,
        ...fields('bookings', 'id orderId status'),
        ...fields('bookings.events', event),
        ...fields('shoots', event),
      });
      const names = new Map(data.clients.map((c) => [c.id, c.name]));
      const orders = new Map(data.documents.map((d) => [d.id, d.number]));
      const options = [
        ...data.bookings
          .filter(
            (b) =>
              b.events.length &&
              (!parsed.data.active || b.status === 'Confirmed'),
          )
          .map((b) => ({
            id: b.id,
            title:
              (names.get(b.events[0].clientId) || b.events[0].name) +
              ' · ' +
              (orders.get(b.orderId) || b.events[0].name),
            kind: 'booking',
            events: b.events,
          })),
        ...data.shoots.map((s) => ({
          id: s.id,
          title: s.name + ' · ' + dateLabel(s.date),
          kind: 'shoot',
          events: [s],
        })),
      ];
      const selected = options.find((p) => p.id === id);
      if (module === 'projects') {
        const { page, q, active } = parsed.data;
        const editing =
          active || custom
            ? []
            : await c.editingJobs
                .find({}, { projection: { name: 1, ref: 1 } })
                .toArray();
        const matches = [
          ...options,
          ...editing.map((j) => ({ id: j._id, title: j.name + ' · ' + j.ref })),
        ]
          .filter((p) => p.title.toLowerCase().includes(q.toLowerCase()))
          .sort(
            (a, b) =>
              a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
          );
        res.json({
          items: matches
            .slice((page - 1) * 25, page * 25)
            .map(({ id, title }) => ({ id, title })),
          more: matches.length > page * 25,
          selected: selected ?? matches.find((p) => p.id === id),
        });
        return;
      }
      const partial = (e: Shoot) => !!e.start !== !!e.end;
      const bookings = data.bookings.flatMap((b) => {
        const events = b.id === id ? b.events : b.events.filter(partial);
        return events.length ? [{ id: b.id, status: b.status, events }] : [];
      });
      const job =
        !custom && id && !selected
          ? await c.editingJobs.findOne(
              { _id: id },
              { projection: { name: 1, ref: 1 } },
            )
          : null;
      res.json({
        revision,
        data: {
          settings: { team: data.settings.team },
          bookings,
          shoots: data.shoots.filter((e) => e.id === id || partial(e)),
          projectTitle: selected?.title ?? (job && job.name + ' · ' + job.ref),
        },
      });
      return;
    }
    const event =
      eventFields +
      ' clientId venue crew resources coverage completed sourceId crewRequirements';
    const { data, revision } = await read({
      ...team,
      ...fields('clients', id ? 'id name phone' : 'id'),
      ...fields('bookings', 'id status acceptedOn estimateId version'),
      ...fields('shoots', event),
      ...fields('bookings.events', event),
      ...(!id && {
        ...payments,
        ...fields('bookings.milestones', 'id due amount label'),
      }),
    });
    const selected = id ? allShoots(data).find((e) => e.id === id) : undefined;
    if (id && !selected) throw new WorkspaceError(404, 'Shoot not found.');
    const show = (e: Shoot) =>
      selected
        ? e.id === id || overlap(e, selected)
        : !!e.date &&
          e.date.slice(0, 7) <= month! &&
          (e.endDate || e.date).slice(0, 7) >= month!;
    const staffed = selected
      ? []
      : allShoots(data).filter((e) => e.crew.length);
    // Compare only events sharing a crew member. Keep the original pair order
    // and emit a single conflict even when several people overlap.
    const roster = new Map<string, number[]>();
    staffed.forEach((event, i) => {
      for (const name of new Set(event.crew)) {
        const indices = roster.get(name) ?? [];
        indices.push(i);
        roster.set(name, indices);
      }
    });
    const conflicts = staffed.flatMap((a, i) => {
      const candidates = new Set(
        a.crew.flatMap((name) => roster.get(name) ?? []),
      );
      return [...candidates]
        .filter((j) => j > i)
        .sort((x, y) => x - y)
        .flatMap((j) => {
          const b = staffed[j];
          return (show(a) || show(b)) && overlap(a, b)
            ? [
                [
                  { id: a.id, date: a.date, name: a.name },
                  { id: b.id, name: b.name },
                ],
              ]
            : [];
        });
    });
    const paid = id ? new Map<string, number>() : totals(data);
    const bookings = data.bookings
      .filter((b) => b.status !== 'Cancelled')
      .flatMap((b) => {
        const events = b.events.filter(show);
        const milestones =
          !id && b.acceptedOn && b.status === 'Confirmed'
            ? b.milestones
                .filter(
                  (m) =>
                    m.due?.startsWith(month!) &&
                    (paid.get(b.id + '/' + m.id) ?? 0) < toPaise(m.amount),
                )
                .map(({ label, due }) => ({ label, due }))
            : [];
        return events.length || milestones.length
          ? [
              {
                id: b.id,
                status: b.status,
                events,
                milestones,
                ...(id && {
                  acceptedOn: b.acceptedOn,
                  estimateId: b.estimateId,
                  version: b.version,
                }),
              },
            ]
          : [];
      });
    res.json({
      revision,
      data: {
        settings: { team: data.settings.team },
        conflicts,
        hasClients: !!data.clients.length,
        clients: selected
          ? data.clients.filter((c) => c.id === selected.clientId)
          : [],
        shoots: data.shoots.filter(show),
        bookings,
      },
    });
  });
  return router;
}
