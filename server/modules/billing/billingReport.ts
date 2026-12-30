import type { EditingJob } from '../editing/editing.js';
import { type StudioData, type Payment, type FinancialEvent, toPaise, splits, netReceived, onMilestone } from '../workspace/workspaceModel.js';
import { available, sum } from './billingAmounts.js';

export function report(d: StudioData, jobs: EditingJob[]) {
  // Index references for this one snapshot. Keep the canonical split and
  // milestone calculations, including refunds and multi-project allocations.
  const numbers = new Map(d.documents.map((doc) => [doc.id, doc.number]));
  const clients = new Map(d.bookings.map((b) => [b.id, b.clientId]));
  const byProject = new Map<string, Payment[]>();
  const reversals = new Map<string, Payment[]>();
  function append(index: Map<string, Payment[]>, key: string, p: Payment) {
    const group = index.get(key) ?? [];
    group.push(p);
    index.set(key, group);
  }
  for (const payment of d.payments) {
    if (payment.reverses) append(reversals, payment.reverses, payment);
    for (const id of new Set(splits(payment).map((s) => s.project)))
      append(byProject, id, payment);
  }
  const events = d.finance || [];
  const histories = new Map<string, FinancialEvent[]>();
  for (const entry of events)
    if (entry.project) {
      const group = histories.get(entry.project) ?? [];
      group.push(entry);
      histories.set(entry.project, group);
    }
  const voids = new Set(
    events.filter((e) => e.type === 'void').map((e) => e.doc),
  );
  const invoices = d.documents.filter((x) => x.kind === 'Final Bill');
  const latestBill = new Map(invoices.map((x) => [x.bookingId || x.jobId, x]));
  const projects = [
    ...d.bookings.map((b) => ({
      id: b.id,
      client: b.clientId,
      name:
        (numbers.get(b.orderId) || 'Booking') +
        ' · ' +
        (b.events[0]?.name || b.date),
      booking: b,
      job: undefined,
    })),
    ...jobs
      .filter((j) => !j.bookingId)
      .map((j) => ({
        id: j._id,
        client: j.clientId,
        name: j.ref + ' · ' + j.name,
        booking: undefined,
        job: j,
      })),
  ].map(({ id, client, name, job, booking }) => {
    const history = histories.get(id) ?? [];
    const terms = history.findLast(
      (e) => e.type === 'agreement' || e.type === 'settle',
    );
    const adjustments = history
      .slice(terms?.type === 'settle' ? history.indexOf(terms) + 1 : 0)
      .filter((e) => e.type === 'adjust');
    const base = booking
      ? toPaise(booking.total)
      : job?.amount != null
        ? toPaise(job.amount)
        : null;
    const lines =
      terms?.lines ??
      (base === null
        ? []
        : [{ label: name, units: 1, rate: base, unit: 'package' }]);
    const subtotal = sum(lines.map((l) => l.units * l.rate));
    const extra = sum(adjustments.map((e) => Math.max(0, e.paise!))),
      discount = -sum(adjustments.map((e) => Math.min(0, e.paise!)));
    const agreed = base === null && !terms ? null : subtotal + extra - discount;
    const latest = latestBill.get(id);
    const scoped = { ...d, payments: byProject.get(id) ?? [] };
    const invoice = latest && !voids.has(latest.id) ? latest : undefined;
    const billed = invoice ? toPaise(invoice.total) : 0,
      paid = toPaise(netReceived(scoped, id));
    const last = history.findLast((entry) => entry.type !== 'timing');
    const cancelled = (booking?.status || job?.state) === 'Cancelled';
    return {
      id,
      client,
      name,
      reference: booking ? numbers.get(booking.orderId) : job?.ref,
      structured: !!booking?.acceptedOn,
      kind: booking ? 'Photography' : 'Editing',
      cancelled,
      settled: terms?.type === 'settle',
      agreed,
      subtotal,
      lines,
      pricing: terms?.pricing || 'Package',
      extra,
      discount,
      adjustments,
      billed,
      paid,
      invoice: invoice?.id,
      number: invoice?.number,
      receivable: Math.max(0, billed - paid),
      unbilled: Math.max(0, (agreed || 0) - billed),
      remaining: Math.max(0, (agreed || 0) - paid),
      draft: last?.type === 'draft' ? last : undefined,
      history,
      outputs: job?.outputs.map((o) => ({
        id: o.id,
        name: o.name,
        unit: o.unit,
        quantity: o.quantity,
        pages: o.pages,
      })),
      revisions: job?.history.flatMap((h, i) =>
        h.charge &&
        h.agreement === 'Agreed' &&
        !history.some((e) => e.source === String(i))
          ? [{ source: String(i), label: h.message, paise: toPaise(h.charge) }]
          : [],
      ),
      milestones: booking?.milestones.map((m) => ({
        id: m.id,
        label: m.label,
        ...(m.rule && {
          due: m.due,
          rule: m.rule,
          basis: m.basis,
          amountPaise: m.amountPaise,
        }),
        remaining: toPaise(m.amount) - toPaise(onMilestone(scoped, id, m.id)),
      })),
    };
  });
  const payments = d.payments.map((p) => ({
    ...p,
    client: p.clientId || (p.bookingId ? clients.get(p.bookingId) : undefined),
    number: p.receiptId ? numbers.get(p.receiptId) : undefined,
    available:
      p.kind === 'Payment'
        ? available([p, ...(reversals.get(p.id) ?? [])], p)
        : 0,
    splits: splits(p),
    left:
      toPaise(p.amount) +
      sum((reversals.get(p.id) ?? []).map((x) => toPaise(x.amount))),
  }));
  const projectIndex = new Map(projects.map((p) => [p.id, p]));
  return {
    projects,
    payments,
    events,
    documents: invoices.map((doc) => {
      const key = doc.bookingId || doc.jobId;
      const p = key ? projectIndex.get(key) : undefined;
      return {
        id: doc.id,
        number: doc.number,
        date: doc.date,
        total: toPaise(doc.total),
        client: doc.client.id,
        project: p?.id,
        status: voids.has(doc.id)
          ? 'Void'
          : p?.invoice !== doc.id
            ? 'Superseded'
            : !p.receivable
              ? 'Paid'
              : p.paid > 0
                ? 'Partially paid'
                : 'Unpaid',
      };
    }),
  };
}
