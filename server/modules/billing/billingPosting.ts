import { randomUUID as uid } from 'node:crypto';
import { z } from 'zod';
import type { EditingJob } from '../editing/editing.js';
import { type StudioData,type Split,type Payment,type FinancialEvent,type DocumentRecord,toPaise,splits,onMilestone,money } from '../workspace/workspaceModel.js';
import { issue } from '../workspace/workspaceActions.js';
import { report } from './billingReport.js';
import { request } from './billingValidation.js';
import { reject,must,sum } from './billingAmounts.js';

const day = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

// Apply in agreed order, independent of trigger dates. Any surplus stays on the receipt.
export function allocateInOrder(
  project: ReturnType<typeof report>['projects'][number],
  paise: number,
): Split[] {
  if (project.agreed === null || (project.cancelled && !project.settled))
    reject('Settle the cancellation or agree pricing first.');
  let left = Math.min(paise, project.remaining);
  const lines: Split[] = [];
  for (const row of project.milestones ?? [
    { id: undefined, remaining: left },
  ]) {
    const applied = Math.min(left, row.remaining);
    if (applied <= 0) continue;
    lines.push({ project: project.id, milestone: row.id, paise: applied });
    left -= applied;
  }
  return lines;
}

export function post(
  d: StudioData,
  jobs: EditingJob[],
  body: z.infer<typeof request>,
  actor: string,
  isOwner: boolean,
  canRefund = false,
) {
  const op = body.operation,
    client = must(d.clients.find((c) => c.id === body.client));
  if (
    !isOwner &&
    ['reverse', 'void', 'settle', 'release', 'timing'].includes(op.type) &&
    !(canRefund && op.type === 'reverse' && op.kind === 'Refund')
  )
    reject('Owner approval required.', 403);
  if (
    'project' in op &&
    ['agreement', 'adjust', 'settle'].includes(op.type) &&
    d.bookings.some((b) => b.id === op.project && b.acceptedOn)
  )
    reject('Accepted pricing requires an approved amendment.');
  const info = report(d, jobs),
    projects = info.projects.filter((p) => p.client === client.id),
    payments = info.payments.filter((p) => p.client === client.id);
  const get = (key: string) => must(projects.find((p) => p.id === key));
  const event: FinancialEvent = {
    client: client.id,
    type: op.type,
    actor,
    at: new Date().toISOString(),
    reason: 'reason' in op ? op.reason : '',
  };
  const snapshot = (doc: Partial<DocumentRecord>) => {
    const issued = issue(d, {
      kind: 'Final Bill',
      client,
      events: [],
      deliverables: [],
      date: day(),
      total: 0,
      received: 0,
      rows: [],
      note: '',
      financial: true,
      ...doc,
    });
    issued.studio.team = [];
    issued.studio.packages = [];
    d.documents.push(issued);
    event.doc = issued.id;
    return issued.id;
  };
  function check(lines: Split[], limit: number) {
    if (sum(lines.map((l) => l.paise)) > limit)
      reject('Allocations exceed available funds.');
    const seen = new Set<string>();
    for (const s of lines) {
      const p = get(s.project);
      if (p.invoice) s.invoice ??= p.invoice;
      const k = p.id + '/' + (s.milestone || '');
      if (seen.has(k)) reject('Combine duplicate allocation lines.');
      seen.add(k);
      if ((p.cancelled && !p.settled) || p.agreed === null)
        reject('Settle the cancellation or agree pricing first.');
      if (s.invoice && s.invoice !== p.invoice)
        reject('Invoice changed. Refresh.', 409);
      if (p.milestones) {
        if (
          must(p.milestones.find((m) => m.id === s.milestone)).remaining <
          s.paise
        )
          reject('Allocation exceeds milestone.');
      } else if (s.milestone) reject('Unexpected milestone.');
      if (
        sum(lines.filter((l) => l.project === p.id).map((l) => l.paise)) >
        p.remaining
      )
        reject(
          'Allocation exceeds project balance. Keep the excess as an advance.',
        );
    }
  }
  function receipt(p: Payment) {
    const balance = toPaise(p.amount) - sum(splits(p).map((s) => s.paise));
    const lines = splits(p).map((s) => {
      const project = get(s.project);
      return {
        label: [
          project.name,
          project.number,
          project.milestones?.find((m) => m.id === s.milestone)?.label,
        ]
          .filter(Boolean)
          .join(' · '),
        value: s.paise / 100,
      };
    });
    if (balance)
      lines.push({ label: 'Unallocated client advance', value: balance / 100 });
    const allocations = splits(p);
    const linked = [...new Set(allocations.map((line) => line.project))];
    const completelyPaid =
      linked.length > 0 &&
      !balance &&
      linked.every(
        (key) =>
          get(key).remaining ===
          sum(
            allocations
              .filter((line) => line.project === key)
              .map((line) => line.paise),
          ),
      );
    const advance =
      !linked.length ||
      allocations.every((line) =>
        d.bookings
          .find((booking) => booking.id === line.project)
          ?.milestones.some(
            (row) =>
              row.id === line.milestone &&
              (row.paymentTrigger === 'booking' ||
                row.paymentTrigger === 'acceptance'),
          ),
      );
    const receiptType =
      p.kind !== 'Payment'
        ? undefined
        : completelyPaid
          ? 'FinalReceipt'
          : advance
            ? 'AdvanceReceipt'
            : 'PartialReceipt';
    p.receiptId = snapshot({
      kind: 'Payment Receipt',
      receiptType,
      ...(linked.length === 1 && {
        projectReference: get(linked[0]).reference,
      }),
      total: p.amount,
      transaction: {
        amount: p.amount,
        kind: p.kind,
        note: p.note,
        mode: p.mode,
      },
      rows: lines,
      note: [p.date, p.mode, p.reference, p.note].filter(Boolean).join(' · '),
    });
    d.payments.push(p);
    event.payment = p.id;
    event.splits = splits(p);
    event.paise = toPaise(p.amount);
  }
  if (op.type === 'collect') {
    if (op.date > day()) reject('Payment date cannot be in the future.');
    if (
      op.reference &&
      d.payments.some(
        (p) => p.reference?.toLowerCase() === op.reference.toLowerCase(),
      )
    )
      reject('Transaction reference already recorded.', 409);
    if (
      !op.reference &&
      !op.confirmDuplicate &&
      payments.some(
        (t) =>
          t.kind === 'Payment' &&
          t.date === op.date &&
          t.mode === op.mode &&
          toPaise(t.amount) === op.paise,
      )
    )
      reject(
        'Similar payment already recorded. Confirm this is a separate transaction.',
        409,
      );
    if (op.autoProject && op.splits.length)
      reject('Choose automatic or manual allocation.');
    const lines = op.autoProject
      ? allocateInOrder(get(op.autoProject), op.paise)
      : op.splits;
    check(lines, op.paise);
    receipt({
      id: uid(),
      clientId: client.id,
      amount: op.paise / 100,
      date: op.date,
      mode: op.mode,
      kind: 'Payment',
      reference: op.reference,
      note: op.note,
      splits: lines,
      bookingId: '',
      milestoneId: '',
      receiptId: '',
      actor,
      at: event.at,
    });
  } else if (op.type === 'allocate') {
    const p = must(
      payments.find((p) => p.id === op.payment && p.kind === 'Payment'),
    );
    check(op.splits, p.available);
    const original = must(d.payments.find((x) => x.id === p.id));
    original.splits = [...splits(original), ...op.splits];
    event.payment = p.id;
    event.splits = op.splits;
    event.paise = sum(op.splits.map((l) => l.paise));
  } else if (op.type === 'release') {
    const p = must(
      payments.find((p) => p.id === op.payment && p.kind === 'Payment'),
    );
    const project = get(op.project);
    const applied = sum(
      payments
        .filter((t) => t.id === p.id || t.reverses === p.id)
        .flatMap((t) =>
          t.splits.filter((s) => s.project === project.id).map((s) => s.paise),
        ),
    );
    if (project.kind !== 'Editing' || op.paise > applied)
      reject('Check editing project allocation.');
    const original = must(d.payments.find((t) => t.id === p.id));
    const release = {
      project: project.id,
      paise: -op.paise,
      invoice: project.invoice,
    };
    original.splits = [...splits(original), release];
    event.payment = p.id;
    event.splits = [release];
    event.paise = op.paise;
  } else if (op.type === 'reverse') {
    const p = must(
      payments.find((p) => p.id === op.payment && p.kind === 'Payment'),
    );
    const amount = op.paise;
    const result: Split[] = [];
    if (op.project) {
      const project = get(op.project);
      const matching = (s: Split) =>
        s.project === project.id && (s.milestone ?? undefined) === op.milestone;
      const applied = sum(
        payments
          .filter((t) => t.id === p.id || t.reverses === p.id)
          .flatMap((t) => t.splits.filter(matching).map((s) => s.paise)),
      );
      const cap = project.milestones
        ? toPaise(onMilestone(d, project.id, must(op.milestone)))
        : project.paid;
      if (amount > Math.min(applied, cap))
        reject('Amount exceeds the reversible allocation.');
      result.push({
        project: project.id,
        invoice: project.invoice,
        milestone: op.milestone,
        paise: -amount,
      });
    } else if (amount > p.available)
      reject('Amount exceeds the unallocated advance.');
    if (amount > p.left) reject('Amount exceeds original payment.');
    receipt({
      id: uid(),
      clientId: client.id,
      bookingId: '',
      milestoneId: '',
      date: day(),
      kind: op.kind,
      reference: '',
      mode: p.mode,
      amount: -amount / 100,
      reverses: p.id,
      note: p.number + ' · ' + op.reason,
      splits: result,
      receiptId: '',
      actor,
      at: event.at,
    });
  } else if (op.type === 'timing') {
    const target = get(op.project);
    const milestone = must(
      target.milestones?.find((m) => m.id === op.milestone),
    );
    if (target.cancelled || milestone.remaining <= 0)
      reject('Choose an outstanding milestone on an active booking.');
    event.project = target.id;
    event.source = milestone.id;
    event.due = op.due;
  } else if (op.type === 'statement') {
    const billed = sum(projects.map((p) => p.billed)),
      received = sum(payments.map((p) => toPaise(p.amount)));
    snapshot({
      kind: 'Client Statement',
      total: billed / 100,
      received: received / 100,
      balance: sum(projects.map((p) => p.receivable)) / 100,
      advance: sum(payments.map((p) => p.available)) / 100,
      rows: [
        ...projects.map((p) => ({
          label:
            p.name +
            ' · ' +
            (p.number || 'Unbilled') +
            ' · Applied ' +
            money(p.paid / 100) +
            ' · Due ' +
            money(p.receivable / 100),
          value: p.billed / 100,
        })),
        ...payments.map((p) => ({
          label: [p.date, p.kind, p.mode, p.number].join(' · '),
          value: p.amount,
        })),
      ],
      note:
        'Issued bills and payments through ' +
        day() +
        '. Unbilled services are excluded from receivables.',
    });
  } else {
    const p = get(op.project);
    event.project = p.id;
    if (
      ['agreement', 'adjust'].includes(op.type) &&
      !p.history.some((h) => h.type === 'agreement') &&
      p.agreed !== null
    ) {
      (d.finance ??= []).push({
        type: 'agreement',
        at: event.at,
        actor,
        client: client.id,
        project: p.id,
        reason: 'Original job price',
        lines: p.lines,
        pricing: 'Package',
        paise: p.subtotal,
      });
    }
    if (op.type === 'void') {
      if (p.invoice !== op.doc) reject('Choose the current bill.');
      event.doc = op.doc;
    } else if (op.type === 'settle') {
      if (!p.cancelled || p.kind !== 'Editing' || p.invoice)
        reject(
          'Void any current invoice before settling a cancelled editing job.',
        );
      if (op.paise < p.paid)
        reject('Refund or release excess allocations before settling.');
      const settled = must(jobs.find((j) => j._id === p.id));
      settled.amount = op.paise / 100;
      settled.revision++;
      event.lines = [
        {
          label: 'Cancellation settlement',
          unit: 'settlement',
          units: 1,
          rate: op.paise,
        },
      ];
      event.paise = op.paise;
    } else {
      if (p.kind !== 'Editing' || p.invoice || (p.cancelled && !p.settled))
        reject('Use an eligible standalone job without an active invoice.');
      if (op.type === 'agreement') {
        if (p.cancelled || (p.agreed !== null && !isOwner))
          reject('Owner approval required for corrections.', 403);
        if (
          new Set(op.lines.filter((l) => l.output).map((l) => l.output))
            .size !== op.lines.filter((l) => l.output).length
        )
          reject('Duplicate service reference.');
        if (
          op.pricing === 'Package' &&
          (op.lines.length !== 1 || op.lines[0].units !== 1)
        )
          reject('Choose one fixed package.');
        for (const l of op.lines)
          if (l.output && !p.outputs?.some((o) => o.id === l.output))
            reject('Unknown output.');
        const value = sum(op.lines.map((l) => l.units * l.rate));
        if (
          value + p.extra - p.discount > 100000000000 ||
          value + p.extra - p.discount < p.paid
        )
          reject('Review the pricing and allocated payments.');
        event.lines = op.lines;
        event.pricing = op.pricing;
        event.paise = value;
        const j = must(jobs.find((j) => j._id === p.id));
        j.amount = value / 100;
        j.revision++;
      } else if (op.type === 'adjust') {
        if (p.agreed === null || p.cancelled) reject('Confirm pricing first.');
        if (
          op.source &&
          (!p.revisions?.some(
            (r) => r.source === op.source && r.paise === op.paise,
          ) ||
            op.discount)
        )
          reject('Revision already used or amount changed.');
        event.source = op.source;
        event.paise = op.discount ? -op.paise : op.paise;
        if (
          p.agreed + event.paise < p.paid ||
          p.agreed + event.paise > 100000000000
        )
          reject('Adjustment exceeds the available balance.');
      } else {
        if (!p.agreed) reject('Agree a positive amount first.');
        if (op.type === 'draft') {
          event.due = op.due;
          event.paise = p.agreed;
        } else {
          const draft = must(p.draft);
          snapshot({
            jobId: p.id,
            projectReference: p.reference,
            total: p.agreed / 100,
            received: p.paid / 100,
            note: draft.reason,
            due: draft.due,
            deliverables: [p.name],
            rows: [
              ...p.lines.map((l) => ({
                label: l.label,
                units: l.units,
                unit: l.unit,
                rate: l.rate / 100,
                value: (l.units * l.rate) / 100,
              })),
              ...p.adjustments.map((e) => ({
                label:
                  (e.paise! < 0 ? 'Discount · ' : 'Additional · ') + e.reason,
                value: e.paise! / 100,
              })),
            ],
            subtotal: p.subtotal / 100,
          });
        }
      }
    }
  }
  (d.finance ??= []).push(event);
  return { id: event.doc };
}

export { reject, must, available } from './billingAmounts.js';
