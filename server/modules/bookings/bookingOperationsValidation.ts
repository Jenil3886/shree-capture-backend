import { z } from 'zod';

const id = z.uuid(),
  reason = z.string().trim().min(1).max(280),
  amount = z.int().min(0).max(10000000000),
  date = z.iso.date();

const stages = z
  .array(reason.max(80))
  .min(1)
  .max(25)
  .refine((a) => new Set(a).size === a.length && !a.includes('Delivered'));

const actions = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('preview') }),
  z.strictObject({
    type: z.literal('timing'),
    item: id,
    start: z.iso.time({ precision: -1 }),
    end: z.iso.time({ precision: -1 }),
    venue: reason.max(160),
    reason,
  }),
  z.strictObject({
    type: z.literal('internal'),
    item: id,
    asset: id,
    quantity: z.int().positive().max(10000),
  }),
  z.strictObject({ type: z.literal('approve'), required: amount, reason }),
  z.strictObject({
    type: z.literal('collect'),
    paise: amount.positive(),
    date,
    mode: z.enum(['Cash', 'UPI', 'Bank Transfer']),
    reference: reason.max(120),
    reason,
  }),
  z.strictObject({ type: z.literal('verify'), payment: id, reason }),
  z.strictObject({
    type: z.literal('refund'),
    payment: id,
    reason,
    paise: amount.positive(),
  }),
  z.strictObject({ type: z.literal('supplier'), item: id, reason }),
  z.strictObject({
    type: z.literal('confirm'),
    advanceException: z.string().trim().max(280),
    resourceException: z.string().trim().max(280),
    reviewed: z.literal(true),
    fingerprint: z.string().length(64),
  }),
  z.strictObject({ type: z.literal('cancel'), reason }),
  z.strictObject({
    type: z.literal('equipment'),
    item: id,
    state: z.enum(['Prepared', 'Returned']),
  }),
  z.strictObject({ type: z.literal('reserve') }),
  z.strictObject({ type: z.literal('completeEvent'), item: id, date }),
  z.strictObject({ type: z.literal('trigger'), item: id, date, reason }),
  z.strictObject({ type: z.literal('deadline'), item: id, date, reason }),
  z.strictObject({ type: z.literal('workflow'), item: id, stages }),
  z.strictObject({ type: z.literal('stage'), item: id, stage: reason }),
  z.strictObject({
    type: z.literal('handoff'),
    item: id,
    date,
    reason,
    recipient: reason,
    approver: reason,
  }),
]);

export const request = z.strictObject({
  quoteId: id,
  version: z.int().positive(),
  requestId: id,
  action: actions,
});
