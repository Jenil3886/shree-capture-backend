import type { ClientSession } from 'mongodb';
import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';
import {
  transfers,
  buildWork,
  calculate,
  type Row,
} from './teamPayCalculation.js';
import {
  units,
  arrangements,
  categories,
  kinds,
  total,
} from './teamPayModel.js';

// Original transfers never change. Later applications and reversals are separate postings.
export async function personalPayments(
  c: StudioCollections,
  member: string,
  page: number,
  size: number,
) {
  const filter = { member, 'op.type': 'pay' };
  const [payments, total] = await Promise.all([
    c.teamLedger
      .find(filter, {
        projection: {
          'op.type': 1,
          'op.date': 1,
          'op.lines': 1,
          'op.amount': 1,
        },
      })
      .sort({ seq: -1 })
      .skip((page - 1) * size)
      .limit(size)
      .toArray(),
    c.teamLedger.countDocuments(filter),
  ]);
  const reversals = payments.length
    ? await c.teamLedger
        .find(
          {
            member,
            'op.type': 'reverse',
            'op.source': { $in: payments.map((p) => p._id) },
          },
          {
            projection: {
              'op.type': 1,
              'op.source': 1,
              'op.kind': 1,
              'op.amount': 1,
              'op.assignment': 1,
            },
          },
        )
        .toArray()
    : [];
  return {
    total,
    items: transfers([...payments, ...reversals]).map(({ date, net }) => ({
      date,
      net,
    })),
  };
}

export async function read(
  c: StudioCollections,
  session: ClientSession,
  summary = false,
) {
  const w = await c.workspaceData.findOne(
    { _id: 'studio' },
    {
      session,
      ...(summary && {
        projection: {
          revision: 1,
          teamRevision: 1,
          scheduleRevision: 1,
          'data.settings.team.id': 1,
          'data.settings.team.name': 1,
          'data.bookings.id': 1,
          'data.bookings.status': 1,
        },
      }),
    },
  );
  const profiles = await c.teamMembers
    .find(
      {},
      {
        session,
        projection: { name: 1, phone: 1, type: 1, roles: 1, skills: 1 },
      },
    )
    .toArray();
  const jobs = await c.editingJobs
    .find({}, { session, projection: { bookingId: 1, ref: 1, state: 1 } })
    .toArray();
  const tasks = await c.workAssignments
    .find(
      { memberId: { $exists: true } },
      { session, projection: { history: 0, notes: 0 } },
    )
    .toArray();
  const events = await c.teamLedger
    .find({}, { session, projection: { 'paper.rows': 0 } })
    .sort({ seq: 1 })
    .toArray();
  const profileById = new Map(
    profiles.map((profile) => [profile._id, profile]),
  );
  const basisByMember = new Map<string, string>();
  const retiredRates = new Set<string>();
  for (const event of events) {
    if (event.op.type === 'basis')
      basisByMember.set(event.member, event.op.basis);
    if (event.op.type === 'retire') retiredRates.add(event.op.source);
  }
  const members = (w?.data.settings.team || []).map((m) => {
    const profile = profileById.get(m.id);
    return {
      id: m.id,
      name: profile?.name || m.name,
      phone: profile?.phone || '',
      roles: profile?.roles || [],
      skills: profile?.skills || [],
      basis:
        basisByMember.get(m.id) ??
        (profile?.type === 'Internal'
          ? 'Internal · unspecified'
          : profile?.type || 'Unspecified'),
    };
  });
  const work = buildWork(
    tasks,
    jobs,
    w?.data.bookings.filter((b) => b.status === 'Cancelled').map((b) => b.id) ||
      [],
  );
  const rates = events.flatMap((e) =>
    e.op.type === 'rate' && !retiredRates.has(e._id)
      ? [{ ...e.op, id: e._id, member: e.member }]
      : [],
  );
  const ledger = {
    units,
    arrangements,
    categories,
    kinds,
    version: [
      w?.teamRevision || 0,
      w?.scheduleRevision || 0,
      w?.revision || 0,
    ].join('/'),
    members,
    rates,
    ...calculate(work, events),
    events: events.map(
      ({
        _id,
        op,
        member,
        paper,
        actor,
        at,
        earned,
        approved,
        settled,
        snapshot,
      }) => ({
        id: _id,
        op,
        member,
        number: paper?.number,
        title: paper?.title,
        actor,
        at,
        earned,
        approved,
        settled,
        snapshot,
      }),
    ),
  };
  return { w, events, work, ledger };
}

export type State = Awaited<ReturnType<typeof read>>;

const views = [
  'Overview',
  'Pending approvals',
  'Outstanding',
  'Upcoming settlements',
  'Partially paid',
  'Paid',
  'Advances',
  'Payment history',
  'Activity & documents',
];

export const ledgerQuery = z.object({
  view: z.enum(['list', 'member', 'rates']),
  page: z.coerce.number().int().min(0).max(100000).default(0),
  tab: z.string().max(50).default(views[0]),
  assignment: z.string().max(160).optional(),
  member: z.string().max(160).optional(),
  project: z.string().max(160).optional(),
  q: z.string().max(300).optional(),
  start: z.string().max(10).optional(),
  end: z.string().max(10).optional(),
  sort: z.string().max(30).optional(),
  role: z.string().max(100).optional(),
  status: z.string().max(100).optional(),
});

export function ledgerPage(
  l: Awaited<ReturnType<typeof read>>['ledger'],
  filters: z.infer<typeof ledgerQuery>,
) {
  const { member: who, project: where, assignment, page, tab } = filters;
  const names = new Map(l.members.map((m) => [m.id, m.name]));
  const name = (key: string) => names.get(key) || 'Former member';
  const label = (r: Row) =>
    [r.project, r.label, r.snapshot?.role || r.role]
      .filter(Boolean)
      .join(' · ');
  const rates = l.rates.filter((r) => r.member === who);
  if (filters.view !== 'list') {
    if (!who) throw new WorkspaceError(400, 'Choose a member.');
    return {
      ...l,
      members: l.members.filter((m) => m.id === who),
      rates,
      events: [],
      rows:
        filters.view === 'rates' ? [] : l.rows.filter((r) => r.member === who),
      payments:
        filters.view === 'rates'
          ? []
          : l.payments.filter((p) => p.member === who),
    };
  }
  const dateMatch = (d: string) =>
    (!filters.start || d >= filters.start) &&
    (!filters.end || d <= filters.end);
  const search = (s: string) =>
    s.toLowerCase().includes((filters.q || '').trim().toLowerCase());
  const match = (id: string) => !who || who === id;
  const relevant = (r: Row) =>
    match(r.member) &&
    (!assignment || assignment === r.id) &&
    (!where || r.projectId === where || r.bookingId === where);
  const account = l.rows.filter(relevant);
  const all = l.payments.filter((p) => match(p.member));
  const scope = Boolean(where || assignment);
  const paid = total(account.map((r) => r.paid));
  const metrics: [string, number][] = [
    ['Committed', total(account.map((r) => r.committed))],
    ['Earned', total(account.map((r) => r.earned))],
    ['Approved', total(account.map((r) => r.approved))],
    ['Applied', paid],
    ['Outstanding', total(account.map((r) => r.due))],
    ...(scope
      ? [
          ['Reimbursed costs', total(account.map((r) => r.reimbursed))] as [
            string,
            number,
          ],
        ]
      : ([
          ['Reimbursements', total(account.map((r) => r.reimbursed))],
          ['Net paid', total(all.map((p) => p.net))],
          ['Advances', total(all.map((p) => p.available))],
        ] as [string, number][])),
  ];
  const date = (r: Row) => r.terms?.due || r.date;
  const applicable = account.filter(
    (r) =>
      (!filters.role || filters.role === r.role) &&
      (!filters.status || filters.status === r.statusLabel),
  );
  const rowMap = new Map(l.rows.map((x) => [x.id, x]));
  const row = (id: string) => rowMap.get(id);
  const relatedIds = new Set(applicable.map((x) => x.id));
  const related = (id: string) => relatedIds.has(id);
  const limited = scope || filters.role || filters.status;
  const entries = l.events
    .slice()
    .reverse()
    .filter(
      (e) =>
        match(e.member) &&
        dateMatch(
          new Date(e.at).toLocaleDateString('en-CA', {
            timeZone: 'Asia/Kolkata',
          }),
        ) &&
        (!limited ||
          ('assignment' in e.op && related(e.op.assignment ?? '')) ||
          ('lines' in e.op &&
            e.op.lines?.some((x) => related(x.assignment)))) &&
        search(
          [
            name(e.member),
            'reason' in e.op ? e.op.reason : '',
            e.op.type,
            e.number,
            'assignment' in e.op &&
              e.op.assignment &&
              row(e.op.assignment)?.project,
          ].join(' '),
        ),
    );
  const payments = all
    .slice()
    .reverse()
    .filter(
      (p) =>
        (tab !== 'Advances' || p.available > 0) &&
        dateMatch(p.date) &&
        (!limited ||
          [...p.lines, ...p.allocations].some((x) => related(x.assignment))) &&
        search(
          [
            p.reference,
            p.mode,
            p.number,
            name(p.member),
            p.note,
            ...p.allocations.map((x) => row(x.assignment)?.project),
          ].join(' '),
        ),
    );
  const list = applicable.filter(
    (r) =>
      dateMatch(date(r)) &&
      search([label(r), name(r.member), r.status, r.statusLabel].join(' ')) &&
      (tab === views[1]
        ? r.pending > 0 || (r.stopped && !r.closed && !r.coveredBy)
        : tab === views[2]
          ? r.due > 0
          : tab === views[3]
            ? r.due > 0 && r.terms?.due
            : tab === views[4]
              ? r.due > 0 && r.paid > 0
              : tab === views[5]
                ? r.approved > 0 &&
                  !r.due &&
                  !r.pending &&
                  r.earned === r.committed
                : true),
  );
  const sort = filters.sort || 'Default';
  if (sort === 'Member') {
    list.sort((a, b) => name(a.member).localeCompare(name(b.member)));
    payments.sort((a, b) => name(a.member).localeCompare(name(b.member)));
    entries.sort((a, b) => name(a.member).localeCompare(name(b.member)));
  } else if (sort === 'Amount') {
    list.sort((a, b) => b.due - a.due);
    payments.sort((a, b) => b.net - a.net);
    entries.sort(
      (a, b) =>
        (('amount' in b.op && b.op.amount) || b.earned || 0) -
        (('amount' in a.op && a.op.amount) || a.earned || 0),
    );
  } else if (sort === 'Newest') {
    list.sort((a, b) => date(b).localeCompare(date(a)));
    payments.sort((a, b) => b.date.localeCompare(a.date));
  } else if (tab === views[3])
    list.sort((a, b) => date(a).localeCompare(date(b)));
  else
    list.sort(
      (a, b) =>
        b.pending - a.pending || b.due - a.due || b.committed - a.committed,
    );
  const activity = tab === views[8],
    cash = tab === views[6] || tab === views[7];
  const size = 12,
    n = activity ? entries.length : cash ? payments.length : list.length;
  const last = Math.max(0, Math.ceil(n / size) - 1),
    current = Math.min(page, last),
    start = current * size;

  const visibleEvents = activity ? entries.slice(start, start + size) : [];
  const visiblePayments = cash ? payments.slice(start, start + size) : [];
  const ids = new Set(
    visiblePayments.flatMap((p) => p.allocations.map((a) => a.assignment)),
  );
  const sources = new Set<string>();
  for (const e of visibleEvents) {
    if ('assignment' in e.op && e.op.assignment) ids.add(e.op.assignment);
    if ('source' in e.op && e.op.source) sources.add(e.op.source);
  }
  const options = Array.from(
    new Map(
      l.rows.map((r) => [r.projectId, { id: r.projectId, name: r.project }]),
    ).values(),
  );
  return {
    ...l,
    members: l.members.map(({ id, name, basis }) => ({ id, name, basis })),
    rates: [],
    events: visibleEvents,
    payments: visiblePayments,
    rows: activity || cash ? [] : list.slice(start, start + size),
    pageInfo: {
      metrics,
      n,
      last,
      current,
      roles: [...new Set(l.rows.map((r) => r.role))],
      statuses: [...new Set(l.rows.map((r) => r.statusLabel))],
      projects: options,
      labels: l.rows
        .filter((r) => ids.has(r.id))
        .map((r) => ({ id: r.id, label: label(r) })),
      numbers: l.payments
        .filter((p) => sources.has(p.id))
        .map((p) => ({ id: p.id, number: p.number })),
    },
  };
}
