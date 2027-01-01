import { documentIdentity } from '../settings/documentIdentity.js';
import { documentDay } from '../documents/documentNames.js';
import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import type { Assignment } from '../assignments/assignments.js';
import {
  type Entry,
  taskKey,
  must,
  type Terms,
  fail,
  piece,
  product,
  norm,
  type Split,
  total,
  today,
  sumLine,
  type Paper,
  money,
} from './teamPayModel.js';
import {
  earning,
  buildWork,
  type Row,
  calculate,
} from './teamPayCalculation.js';
import { type State } from './teamPayRead.js';

export async function save(
  c: StudioCollections,
  session: ClientSession,
  e: Entry,
) {
  await c.teamLedger.insertOne(e, { session });
  const op = e.op;
  const actions = [
    'team.' + (op.type === 'pay' && op.advance ? 'advance' : op.type),
  ];
  if (op.type === 'pay' && op.advance && op.lines.length)
    actions.push('team.pay');
  if (e.earned && op.type === 'terms') actions.push('team.earn');
  if (e.settled?.length) actions.push('team.settled');
  for (const action of actions)
    await c.workspaceAudit.insertOne(
      {
        actor: e.actor,
        action,
        category: 'business',
        timestamp: new Date(e.at),
        target: e._id,
        operationId: e._id,
        documentNumber: e.paper?.number,
        result: 'success',
      },
      { session },
    );
}

export async function captureAcceptance(
  c: StudioCollections,
  session: ClientSession,
  a: Assignment,
  actor: string,
) {
  if (!a.memberId || (!a.accepted?.length && !a.editing?.accepted)) return;
  const events = await c.teamLedger
    .find({ member: a.memberId }, { session, projection: { paper: 0 } })
    .sort({ seq: 1 })
    .toArray();
  const last = events.filter((e) => e.snapshot?.tasks.includes(a._id)).at(-1);
  if (!last || last.op.type !== 'terms' || last.op.propose || !last.snapshot)
    return;
  const t = last.op;
  if (
    events.some(
      (e) =>
        e.seq > last.seq &&
        taskKey(e) === t.assignment &&
        ['terms', 'exclude', 'close'].includes(e.op.type),
    )
  )
    return;
  const tasks = await c.workAssignments
    .find({ _id: { $in: last.snapshot.tasks } }, { session })
    .toArray();
  const entry: Entry = {
    _id: randomUUID(),
    member: a.memberId,
    actor,
    at: new Date().toISOString(),
    digest: 'operational',
    seq: 0,
    op: { type: 'earn', assignment: t.assignment, quantity: 0 },
  };
  const quantity = earning(
    entry,
    t,
    last.snapshot,
    buildWork(tasks, [], []),
    events,
  );
  if (!entry.earned) return;
  entry.op = { type: 'earn', assignment: t.assignment, quantity };
  entry.seq = must(
    await c.workspaceData.findOneAndUpdate(
      { _id: 'studio' },
      { $inc: { teamRevision: 1 } },
      { session, returnDocument: 'after', projection: { teamRevision: 1 } },
    ),
  ).teamRevision!;
  await save(c, session, entry);
}

function validateTerms(op: Terms, r: Row, rows: Row[]) {
  if ((r.stopped && r.status !== 'Completed') || r.closed || r.coveredBy)
    fail('Select active or completed work.');
  const u = op.unit;
  const quantity = op.quantity;
  if (!Number.isInteger(quantity * (u === 'Day' ? 2 : u === 'Hour' ? 4 : 1)))
    fail('Use whole units, half-days or quarter-hours.');
  if (
    ['Assignment', 'Custom', 'Booking', 'Editing job'].includes(u) &&
    quantity !== 1
  )
    fail('Fixed compensation requires one unit.');
  if (u === 'Booking' && (r.kind !== 'booking' || r.eventId))
    fail('Select a booking-wide assignment.');
  if (u === 'Function' && (r.kind === 'editing' || quantity !== r.quantity))
    fail('Match the number of assigned functions.');
  const byAlbum = u === 'Album page' && /^albums?$/i.test(r.unit || '');
  if (byAlbum && quantity % r.quantity !== 0)
    fail('Enter a whole number of agreed pages per assigned album.');
  if (
    piece(u) &&
    (r.kind !== 'editing' || (!byAlbum && quantity !== r.quantity))
  )
    fail('Match the editing quantity allocated to this member.');
  if (u === 'Editing job' && r.kind !== 'editing') fail('Select editing work.');
  product(quantity, op.rate);
  const grouped =
    u === 'Editing job'
      ? rows.filter(
          (x) =>
            x.kind === 'editing' &&
            x.projectId === r.projectId &&
            !x.stopped &&
            !x.batch,
        )
      : [r];
  if (
    !grouped.includes(r) ||
    grouped.some(
      (x) =>
        x.id !== r.id &&
        (x.terms ||
          (x.coveredBy && x.coveredBy !== r.id) ||
          x.excluded ||
          x.committed),
    )
  )
    fail(
      'Editing work already covered. Use a separate assignment or adjustment.',
    );
  if (
    r.kind !== 'editing' &&
    rows.some(
      (x) =>
        x.id !== r.id &&
        x.terms &&
        (!x.closed || x.earned) &&
        x.kind !== 'editing' &&
        x.projectId === r.projectId &&
        norm(x.snapshot?.role || x.role) === norm(r.role) &&
        (x.snapshot?.events || x.events).some((i) => r.events.includes(i)),
    )
  )
    fail('This role and function already have an agreement for this member.');
  return grouped.map((a) => a.id);
}

export function processEntry(e: Entry, state: State) {
  const { work, events, ledger } = state;
  const member = must(ledger.members.find((m) => m.id === e.member));
  const rows = ledger.rows.filter((r) => r.member === e.member);
  const payments = ledger.payments.filter((p) => p.member === e.member);
  const op = e.op;
  const history = events.filter((t) => t.member === e.member);
  const row = (id: string) => must(rows.find((r) => r.id === id));
  const transfer = (id: string) => must(payments.find((p) => p.id === id));
  function check(lines: Split[], balance: number) {
    if (lines.length !== new Set(lines.map((l) => l.assignment)).size)
      fail('Combine duplicate lines.');
    for (const l of lines)
      if (l.amount > row(l.assignment).due)
        fail('Allocation exceeds the approved balance.');
    const left = balance - total(lines.map((l) => l.amount));
    if (left < 0) fail('Allocation exceeds funds.');
    return left;
  }
  if (op.type === 'rate') {
    if (
      ledger.rates.some(
        (r) =>
          r.member === e.member &&
          norm(r.role) === norm(op.role) &&
          norm(r.service) === norm(op.service) &&
          r.unit === op.unit &&
          r.effective === op.effective &&
          r.rate === op.rate,
      )
    )
      fail('This rate already exists.', 409);
  } else if (op.type === 'retire') {
    must(ledger.rates.find((r) => r.member === e.member && r.id === op.source));
  } else if (op.type === 'pay') {
    if (op.date > today()) fail('Choose a payment date up to today.');
    const remainder = check(op.lines, op.amount);
    if (Boolean(remainder) !== op.advance)
      fail('Explicitly authorize any unallocated advance.');
    if (
      op.reference &&
      ledger.payments.some((p) => norm(p.reference) === norm(op.reference))
    )
      fail('Transaction reference already used.', 409);
    if (
      !op.reference &&
      !op.repeat &&
      payments.some(
        (p) =>
          p.amount === op.amount && p.date === op.date && op.mode === p.mode,
      )
    )
      fail(
        'Similar transfer found. Give a repeat reason if this is a separate payment.',
        409,
      );
  } else if (op.type === 'apply') {
    check(op.lines, transfer(op.source).available);
  } else if (op.type === 'reverse') {
    const p = transfer(op.source);
    if (!op.assignment && op.kind === 'Release to advance')
      fail('Select an applied allocation.');
    if (
      op.amount >
      (op.assignment ? sumLine(p.allocations, op.assignment) : p.available)
    )
      fail('Amount exceeds remaining original funds.');
  } else if (op.type === 'issue') {
    if (op.kind === 'Payment acknowledgement') transfer(must(op.source));
    else if (op.source) fail('Unexpected transfer.');
    if (op.kind === 'Salary slip') {
      if (
        member.basis !== 'Fixed salary' ||
        !op.month ||
        op.month > documentDay().slice(0, 7)
      )
        fail(
          'Choose a current or past salary period for a fixed-salary team member.',
        );
      if (
        !payments.some(
          (payment) => payment.date.startsWith(op.month!) && payment.net > 0,
        )
      )
        fail('Record a payment for this salary period before issuing a slip.');
    } else if (op.month) fail('A salary period is only used on salary slips.');
  } else if ('assignment' in op) {
    const r = row(op.assignment);
    if (op.type === 'terms' || op.type === 'exclude') {
      if (
        r.coveredBy ||
        r.closed ||
        r.earned ||
        history.some((x) => taskKey(x) === r.id && x.earned)
      )
        fail('Accepted or covered work requires a separate adjustment.');
      if (op.type === 'exclude') {
        if (
          (op.coverage === 'Salary covered' &&
            member.basis !== 'Fixed salary') ||
          (op.coverage === 'Partner covered' && member.basis !== 'Core partner')
        )
          fail('Review the member payment basis.');
      } else {
        if (
          ['Fixed salary', 'Core partner'].includes(member.basis) &&
          !op.extra
        )
          fail('Explicit extra compensation approval is required.');
        if (r.batch && !op.extra) fail('Authorize revision work separately.');
        if (r.terms && !r.terms.propose && op.propose)
          fail('An agreement cannot return to proposal.');
        const tasks = validateTerms(op, r, rows);
        e.snapshot = {
          tasks,
          ...(op.unit === 'Album page' && {
            pagesPerUnit: op.quantity / r.quantity,
          }),
          project: r.project,
          projectId: r.projectId,
          bookingId: r.bookingId,
          eventId: r.eventId,
          events: r.events,
          role: r.role,
          memberName: member.name,
          basis: member.basis,
          label: r.label,
        };
        if (!op.propose) earning(e, op, e.snapshot, work, events);
      }
    } else if (op.type === 'approve') {
      if (!r.pending || (r.stopped && !r.closed))
        fail('Review cancellation or check pending earnings.');
      e.approved = r.pending;
    } else if (op.type === 'adjust') {
      if (
        r.closed ||
        r.stopped ||
        r.coveredBy ||
        (!r.excluded && (!r.terms || r.terms.propose))
      )
        fail('Select agreed work or review cancellation.');
      if (op.kind === 'Reimbursement') {
        if (!op.checked || !op.proof)
          fail('Verify against Expenses and enter the unique claim reference.');
        if (
          events.some(
            (x) =>
              x.op.type === 'adjust' && norm(x.op.proof) === norm(op.proof),
          )
        )
          fail('Claim reference already reimbursed.', 409);
        e.claim = norm(op.proof);
        if (
          state.w?.data.expenses.some(
            (x) =>
              norm(x.id) === e.claim || x.reference?.toLowerCase() === e.claim,
          )
        )
          fail('Expense already recorded.');
      } else if (op.proof) fail('Only reimbursements have claim references.');
      if (
        op.kind === 'Reduction' &&
        op.amount > Math.min(r.due, r.approved - r.reimbursed)
      )
        fail(
          'Only unpaid approved compensation can be reduced. Correct payments first.',
        );
      if (history.some((x) => JSON.stringify(x.op) === JSON.stringify(op)))
        fail('Adjustment already recorded. Use a distinct reason.', 409);
      e.earned = e.approved = op.kind === 'Reduction' ? -op.amount : op.amount;
    } else if (op.type === 'close') {
      if (!r.stopped || r.closed || r.coveredBy)
        fail('Select cancelled or replaced work requiring settlement.');
      e.earned = op.fee;
      e.approved = op.fee + r.pending;
    }
  }
  if (op.type === 'pay' || op.type === 'apply')
    e.settled = op.lines
      .filter((l) => row(l.assignment).due === l.amount)
      .map((l) => l.assignment);
  if (['pay', 'issue', 'reverse', 'apply'].includes(op.type)) {
    const after = calculate(work, [...events, e]);
    const own = after.rows.filter((x) => x.member === e.member);
    const paid = after.payments.filter((p) => p.member === e.member);
    const studioData = must(state.w).data;
    const { studio, brand } = documentIdentity(studioData.settings);
    const { name, email, address, contacts } = studio;
    const title =
      op.type === 'issue'
        ? op.kind
        : op.type === 'pay'
          ? 'Payment voucher'
          : op.type === 'reverse'
            ? op.kind
            : 'Advance allocation';
    const period =
      op.type === 'issue' && op.kind === 'Salary slip' ? op.month : undefined;
    const periodPayments = period
      ? paid.filter((payment) => payment.date.startsWith(period))
      : [];
    const lines: Paper['rows'] = [];
    const references = new Set<string>();
    const label = (id: string) => {
      const r = row(id);
      const bookingId =
        r.snapshot?.bookingId ||
        (r.kind === 'booking' ? r.projectId : undefined);
      const order = studioData.bookings.find(
        (booking) => booking.id === bookingId,
      )?.orderId;
      const reference = studioData.documents.find(
        (doc) => doc.id === order,
      )?.number;
      if (reference) references.add(reference);
      return [
        r.snapshot?.project || r.project,
        r.snapshot?.label || r.label,
        r.snapshot?.role || r.role,
        id.slice(0, 8),
      ].join(' · ');
    };
    const source =
      op.type === 'pay'
        ? op
        : op.type === 'issue' && op.source
          ? transfer(op.source)
          : undefined;
    if (period) {
      lines.push(
        ...periodPayments.map((payment) => ({
          label: [payment.number, payment.date, payment.mode]
            .filter(Boolean)
            .join(' · '),
          amount: payment.net,
        })),
      );
    } else if (source) {
      lines.push(
        ...source.lines.map((l) => ({
          label: label(l.assignment),
          amount: l.amount,
        })),
      );
      const advance = source.amount - total(source.lines.map((l) => l.amount));
      if (advance)
        lines.push({
          label: 'Unallocated advance at payment',
          amount: advance,
        });
    } else if (op.type === 'reverse') {
      lines.push({
        label:
          transfer(op.source).number +
          ' · ' +
          (op.assignment ? label(op.assignment) : 'Advance'),
        amount: -op.amount,
      });
    } else if (op.type === 'apply') {
      lines.push(
        ...op.lines.map((l) => ({
          label: transfer(op.source).number + ' · ' + label(l.assignment),
          amount: l.amount,
        })),
      );
    } else {
      for (const r of own.filter((r) => r.committed || r.earned || r.closed)) {
        const detail = [
          'Committed ' + money(r.committed),
          'Approved ' + money(r.approved),
          'Applied ' + money(r.paid),
          'Due ' + money(r.due),
          r.adjustments ? 'Adjustments ' + money(r.adjustments) : '',
          r.reimbursed ? 'Reimbursement ' + money(r.reimbursed) : '',
        ]
          .filter(Boolean)
          .join(' · ');
        lines.push({ label: label(r.id), detail, amount: r.earned });
      }
      for (const p of paid) {
        const summary = op.type === 'issue' && op.kind === 'Settlement summary';
        const detail = [
          ...(summary
            ? p.allocations.map(
                (l) => row(l.assignment).project + ' ' + money(l.amount),
              )
            : []),
          'Available advance ' + money(p.available),
        ].join(' · ');
        lines.push({
          label: [p.number, p.date, p.mode, p.reference]
            .filter(Boolean)
            .join(' · '),
          detail,
          allocation: true,
          amount: p.net,
        });
      }
    }
    e.paper = {
      title,
      number: '', // Set only when the entry and its sequence are committed.
      issuedOn: documentDay(new Date(e.at)),
      ...(period && { period }),
      ...(references.size && { references: [...references] }),
      studio: { name, email, address, contacts },
      ...(brand && { brand }),
      member: member.name,
      phone: member.phone,
      date: source?.date || today(),
      method: source
        ? [
            source.mode,
            source.reference,
            op.type === 'issue' && op.source ? transfer(op.source).number : '',
          ]
            .filter(Boolean)
            .join(' · ')
        : '',
      rows: lines,
      amount: period
        ? total(periodPayments.map((payment) => payment.net))
        : source?.amount,
      paid: total(paid.map((p) => p.net)),
      credit: total(paid.map((p) => p.available)),
      approved: total(own.map((r) => r.approved)),
      outstanding: total(own.map((r) => r.due)),
      earned: total(own.map((r) => r.earned)),
    };
  }
}
