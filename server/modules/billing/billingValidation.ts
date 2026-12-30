import { z } from 'zod';

export const id = z.uuid(),
  cash = z.int().min(0).max(100000000000),
  positive = cash.min(1),
  reason = z.string().trim().min(1).max(300),
  date = z.iso.date();

const line = z.strictObject({
  label: reason,
  unit: reason,
  units: z.int().min(1).max(1000000),
  rate: cash,
  output: id.optional(),
});

// Order forms use stable instalment names. Existing custom milestones may use UUIDs.
const milestoneId = z.union([id, z.enum(['advance', 'event', 'delivery'])]);

const split = z.strictObject({
  project: id,
  milestone: milestoneId.optional(),
  invoice: id.optional(),
  paise: positive,
});

const allocations = z.array(split).max(100);

const project = { project: id };

export const op = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('agreement'),
    ...project,
    pricing: z.enum(['Package', 'Items']),
    lines: z.array(line).min(1).max(100),
    reason,
  }),
  z.strictObject({
    type: z.literal('adjust'),
    ...project,
    paise: positive,
    discount: z.boolean(),
    reason,
    source: z.string().max(100).optional(),
  }),
  z.strictObject({
    type: z.literal('draft'),
    ...project,
    due: date.optional(),
    reason,
  }),
  z.strictObject({ type: z.literal('issue'), ...project }),
  z.strictObject({ type: z.literal('void'), ...project, doc: id, reason }),
  z.strictObject({
    type: z.literal('settle'),
    ...project,
    paise: cash,
    reason,
  }),
  z.strictObject({
    type: z.literal('collect'),
    autoProject: id.optional(),
    paise: positive,
    date,
    mode: z.enum(['Cash', 'UPI', 'Bank Transfer']),
    reference: z.string().trim().max(120),
    note: z.string().trim().max(300),
    confirmDuplicate: z.boolean().optional(),
    splits: allocations,
  }),
  z.strictObject({
    type: z.literal('allocate'),
    payment: id,
    splits: allocations.min(1),
  }),
  z.strictObject({
    type: z.literal('release'),
    payment: id,
    ...project,
    paise: positive,
    reason,
  }),
  z.strictObject({
    type: z.literal('reverse'),
    payment: id,
    paise: positive,
    project: id.optional(),
    milestone: milestoneId.optional(),
    reason,
    kind: z.enum(['Correction', 'Refund']),
  }),
  z.strictObject({
    type: z.literal('timing'),
    ...project,
    milestone: milestoneId,
    due: date,
    reason,
  }),
  z.strictObject({ type: z.literal('statement') }),
]);

export const request = z.strictObject({
  requestId: id,
  client: id,
  revision: z.int().nonnegative(),
  operation: op,
});
