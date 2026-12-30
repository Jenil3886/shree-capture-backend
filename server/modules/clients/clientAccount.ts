import { z } from 'zod';
import { toPaise } from '../workspace/workspaceModel.js';
import { report } from '../billing/billing.js';
import { profile, section } from './clientQuery.js';

export const belongs = (id: string) => ({ $eq: ['$$row.clientId', id] });

export const paymentFields = {
  'payments.bookingId': 1,
  'payments.amount': 1,
  'payments.splits.project': 1,
  'payments.splits.paise': 1,
};

// Keep the same report and settlement rules as Payments. Page only after
// calculating whole-account totals and accounting for off-page reversals.
export function clientAccount(
  l: ReturnType<typeof report>,
  q: z.infer<typeof profile>,
  id: string,
  name: string,
) {
  const byId = new Map(l.projects.map((p) => [p.id, p]));
  const valid = (key?: string) =>
    key && byId.has(key) && (!q.project || key === q.project);
  const match = (date: string) =>
    (!q.from || date >= q.from) && (!q.to || date <= q.to);
  const contains = (parts: unknown[]) =>
    parts.join(' ').toLowerCase().includes(q.q.toLowerCase().trim());
  const receipts = l.payments.filter((r) => r.client === id);
  const payments = receipts
    .filter(
      (r) =>
        (!q.project || r.splits.some((s) => valid(s.project))) &&
        (!q.mode || q.mode === r.mode) &&
        match(r.date) &&
        contains([
          name,
          r.number,
          r.reference,
          r.note,
          ...r.splits.flatMap((s) => [
            byId.get(s.project)?.name,
            byId.get(s.project)?.reference,
          ]),
        ]),
    )
    .reverse();
  const documents = l.documents
    .filter(
      (b) =>
        valid(b.project) &&
        match(b.date) &&
        contains([
          name,
          b.number,
          byId.get(b.project!)?.name,
          byId.get(b.project!)?.reference,
        ]),
    )
    .reverse();
  const events = l.events
    .filter(
      (e) =>
        !q.project ||
        valid(e.project) ||
        e.splits?.some((s) => valid(s.project)),
    )
    .reverse();
  const selected = l.projects.filter((p) => valid(p.id));
  const total = (
    key: 'agreed' | 'billed' | 'paid' | 'receivable' | 'unbilled',
  ) => selected.reduce((n, p) => n + (p[key] ?? 0), 0);
  const visible = (r: (typeof receipts)[number]) =>
    q.project
      ? r.splits.reduce((n, s) => n + (valid(s.project) ? s.paise : 0), 0)
      : toPaise(r.amount);
  return {
    totals: {
      agreed: total('agreed'),
      billed: total('billed'),
      paid: q.project
        ? total('paid')
        : receipts.reduce((n, r) => n + toPaise(r.amount), 0),
      receivable: total('receivable'),
      unbilled: total('unbilled'),
      advances: receipts.reduce((n, r) => n + r.available, 0),
      visible: payments.reduce((n, r) => n + visible(r), 0),
    },
    counts: {
      projects: l.projects.length,
      payments: payments.length,
      invoices: documents.length,
      events: events.length,
    },
    projects: section(l.projects, q.projectPage ?? 1).map((p) => ({
      id: p.id,
      client: id,
      name: p.name,
      kind: p.kind,
      reference: p.reference,
      number: p.number,
      invoice: p.invoice,
      agreed: p.agreed,
      billed: p.billed,
      paid: p.paid,
      unbilled: p.unbilled,
      receivable: p.receivable,
      remaining: p.remaining,
      cancelled: p.cancelled,
      settled: p.settled,
      milestones: p.milestones?.map(({ id, label, due, remaining }) => ({
        id,
        label,
        due,
        remaining,
      })),
    })),
    payments: section(payments, q.exportPage ?? q.payments).map((r) => {
      const balances = new Map<
        string,
        { project: string; milestone?: string; paise: number }
      >();
      for (const item of [r, ...receipts.filter((t) => t.reverses === r.id)])
        for (const { project, milestone, paise } of item.splits) {
          if (!byId.has(project)) continue;
          const key = JSON.stringify([project, milestone]);
          balances.set(key, {
            project,
            milestone,
            paise: (balances.get(key)?.paise ?? 0) + paise,
          });
        }
      return {
        id: r.id,
        client: id,
        number: r.number,
        receiptId: r.receiptId,
        date: r.date,
        mode: r.mode,
        note: r.note,
        reference: r.reference,
        amount: r.amount,
        kind: r.kind,
        left: r.left,
        available: r.available,
        visiblePaise: visible(r),
        remainingSplits: [...balances.values()].filter((s) => s.paise > 0),
        splits: r.splits
          .filter((s) => byId.has(s.project))
          .map(({ project, paise }) => ({ project, paise })),
      };
    }),
    documents: section(documents, q.invoices).map(
      ({ id, number, date, total, project, status }) => ({
        id,
        number,
        date,
        total,
        project,
        status,
        client: byId.get(project!)!.client,
      }),
    ),
    events: section(events, q.events).map((e) => ({
      client: id,
      type: e.type,
      actor: e.actor,
      at: e.at,
      reason: e.reason,
      paise: e.paise,
      doc: e.type === 'statement' ? e.doc : undefined,
    })),
  };
}
