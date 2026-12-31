import type { Assignment } from '../assignments/assignments.js';
import {
  type Entry,
  sumLine,
  total,
  type Terms,
  type Snapshot,
  must,
  piece,
  taskKey,
  product,
} from './teamPayModel.js';

export function transfers(events: Entry[]) {
  const adjustments = new Map<string, Entry['op'][]>();
  for (const { op } of events) {
    if (op.type !== 'apply' && op.type !== 'reverse') continue;
    const group = adjustments.get(op.source) ?? [];
    group.push(op);
    adjustments.set(op.source, group);
  }
  return events.flatMap((e) => {
    const p = e.op;
    if (p.type !== 'pay') return [];
    const lines = [...p.lines];
    let net = p.amount;
    for (const op of adjustments.get(e._id) ?? []) {
      if (op.type === 'apply') lines.push(...op.lines);
      if (op.type === 'reverse') {
        if (op.kind !== 'Release to advance') net -= op.amount;
        if (op.assignment)
          lines.push({ assignment: op.assignment, amount: -op.amount });
      }
    }
    const allocations = [...new Set(lines.map((l) => l.assignment))]
      .map((assignment) => ({ assignment, amount: sumLine(lines, assignment) }))
      .filter((l) => l.amount > 0);
    return [
      {
        ...p,
        id: e._id,
        member: e.member,
        number: e.paper?.number,
        net,
        allocations,
        available: net - total(allocations.map((l) => l.amount)),
      },
    ];
  });
}

type Work = ReturnType<typeof buildWork>[number];

export function buildWork(
  tasks: Assignment[],
  jobs: { _id: string; bookingId?: string; state: string; ref: string }[],
  cancelled: string[],
) {
  const jobsById = new Map(jobs.map((job) => [job._id, job]));
  const cancelledBookings = new Set(cancelled);
  return tasks.flatMap((a) => {
    if (!a.memberId) return [];
    const job = jobsById.get(a.scope.projectId);
    const bookingId =
      a.scope.kind === 'booking' ? a.scope.projectId : job?.bookingId;
    return [
      {
        id: a._id,
        member: a.memberId,
        memberName: a.memberName || '',
        project: a.project,
        projectId: a.scope.projectId,
        bookingId,
        role: a.role,
        kind: a.scope.kind,
        eventId: a.scope.eventId,
        label: a.editing
          ? [job?.ref, a.editing.name, a.editing.batch ? 'Revision' : '']
              .filter(Boolean)
              .join(' · ')
          : a.intervals.map((i) => i.name).join(' / '),
        events: a.intervals.map((i) => i.eventId),
        status: a.status,
        stopped:
          ['Replaced', 'Cancelled'].includes(a.status) ||
          job?.state === 'Cancelled' ||
          cancelledBookings.has(bookingId || ''),
        accepted: a.editing?.accepted ?? a.accepted?.length ?? 0,
        quantity: a.editing?.quantity ?? a.intervals.length,
        unit: a.editing?.unit,
        date: a.editing?.due || a.intervals[0]?.start.slice(0, 10) || '',
        batch: a.editing?.batch,
      },
    ];
  });
}

// Fixed and time agreements earn once. Unit agreements earn only the cumulative accepted delta.
function target(t: Terms, s: Snapshot, work: Work[]) {
  const tasks = s.tasks.map((id) => must(work.find((w) => w.id === id)));
  const a = tasks[0];
  if (t.unit === 'Album page')
    return Math.min(a.accepted * (s.pagesPerUnit || 1), t.quantity);
  if (piece(t.unit)) return Math.min(a.accepted, t.quantity);
  if (t.unit === 'Function') return Math.min(t.quantity, a.accepted);
  return tasks.every((x) => x.status === 'Completed') ? t.quantity : 0;
}

export function calculate(work: Work[], events: Entry[]) {
  const payments = transfers(events);
  const workById = new Map(work.map((item) => [item.id, item]));
  const historyByAssignment = new Map<string, Entry[]>();
  const supersedingSequence = new Map<string, number>();
  for (const event of events) {
    const id = taskKey(event);
    if (!id) continue;
    const history = historyByAssignment.get(id) ?? [];
    history.push(event);
    historyByAssignment.set(id, history);
    if (event.op.type === 'terms' || event.op.type === 'exclude')
      supersedingSequence.set(
        id,
        Math.max(supersedingSequence.get(id) ?? -Infinity, event.seq),
      );
  }
  const rows = work.map((a) => {
    const history = historyByAssignment.get(a.id) ?? [];
    const latest = history
      .filter((e) => e.op.type === 'terms' || e.op.type === 'exclude')
      .at(-1);
    const terms = latest?.op.type === 'terms' ? latest.op : undefined;
    const excluded =
      latest?.op.type === 'exclude' ? latest.op.coverage : undefined;
    const snapshot = latest?.snapshot;
    const coveredBy = events.findLast(
      (e) =>
        e.op.type === 'terms' &&
        e.op.assignment !== a.id &&
        e.snapshot?.tasks.includes(a.id) &&
        (supersedingSequence.get(e.op.assignment) ?? e.seq) <= e.seq,
    )?.op;
    const closed = history.some((e) => e.op.type === 'close');
    const stopped =
      a.stopped ||
      Boolean(snapshot?.tasks.some((id) => workById.get(id)?.stopped));
    const approved = total(history.map((e) => e.approved || 0)),
      earned = total(history.map((e) => e.earned || 0));
    const paid = total(payments.map((p) => sumLine(p.allocations, a.id)));
    const changes = history.filter((e) =>
      ['adjust', 'close'].includes(e.op.type),
    );
    const reimbursed = total(
      changes.map((e) =>
        e.op.type === 'adjust' && e.op.kind === 'Reimbursement'
          ? e.approved || 0
          : 0,
      ),
    );
    const adjustments = total(changes.map((e) => e.earned || 0)) - reimbursed;
    const committed = closed
      ? earned
      : (!terms || terms.propose ? 0 : product(terms.quantity, terms.rate)) +
        adjustments +
        reimbursed;
    const pending = earned - approved,
      due = approved - paid;
    const status =
      closed && !due && !pending
        ? 'Closed'
        : pending
          ? 'Pending approval'
          : due
            ? paid
              ? 'Partially paid'
              : 'Payable'
            : approved && approved === committed
              ? 'Paid'
              : excluded ||
                (coveredBy
                  ? 'Covered'
                  : terms
                    ? terms.propose
                      ? 'Proposed'
                      : 'Agreed'
                    : 'Price pending');
    return {
      ...a,
      stopped,
      terms,
      excluded,
      coveredBy: coveredBy?.type === 'terms' ? coveredBy.assignment : undefined,
      snapshot,
      closed,
      committed,
      earned,
      approved,
      paid,
      adjustments,
      reimbursed,
      pending,
      due,
      statusLabel: status,
      history: history.map((e) => e._id),
    };
  });
  return { rows, payments };
}

export type Row = ReturnType<typeof calculate>['rows'][number];

export function earning(
  entry: Entry,
  terms: Terms,
  s: Snapshot,
  work: Work[],
  events: Entry[],
) {
  const accepted = target(terms, s, work);
  const prior = total(
    events
      .filter(
        (e) =>
          taskKey(e) === terms.assignment &&
          ['terms', 'earn'].includes(e.op.type),
      )
      .map((e) => e.earned || 0),
  );
  entry.earned = Math.max(0, product(accepted, terms.rate) - prior);
  return accepted;
}
