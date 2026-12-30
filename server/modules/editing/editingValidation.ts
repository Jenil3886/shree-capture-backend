import { z } from 'zod';

export const id = z.uuid(),
  short = z.string().trim().min(1).max(160),
  text = z.string().trim().max(2000),
  reason = text.refine((v) => !!v);

export const qty = z.int().min(1).max(1000000),
  date = z.iso.date(),
  optionalDate = z.union([date, z.literal('')]).default('');

const amount = z
  .number()
  .nonnegative()
  .max(999999999)
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 0.00001);

const url = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((s) => {
    const u = new URL(s);
    return !u.username && !u.password;
  });

const link = url.optional();

export const spec = z
  .strictObject({
    name: short,
    service: short,
    quantity: qty,
    unit: short,
    duration: short.optional(),
    pages: qty.optional(),
    size: short.optional(),
    start: optionalDate,
    due: optionalDate,
    instructions: text.default(''),
    source: link,
    reference: link,
  })
  .refine((s) => !s.start || !s.due || s.start <= s.due);

const base = { id, revision: z.int().nonnegative() },
  out = { ...base, output: id },
  task = { ...out, task: id },
  batch = { ...out, batch: id };

const proof = { approver: short, approvedOn: date, method: short };

export const operation = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('create'),
    clientId: id.optional(),
    client: short.optional(),
    phone: z.string().trim().max(40).optional(),
    name: short,
    due: optionalDate,
    amount: amount.optional(),
    brief: text.default(''),
    priority: short.default('Normal'),
    external: text.default(''),
    outputs: z.array(spec).min(1).max(100),
    repeat: id.optional(),
  }),
  z.strictObject({
    type: z.literal('details'),
    ...base,
    name: short,
    brief: text,
    priority: short,
    due: optionalDate,
    external: text,
  }),
  z.strictObject({ type: z.literal('terms'), ...base, amount }),
  z.strictObject({
    type: z.literal('state'),
    ...base,
    state: z.enum(['On hold', 'Active', 'Cancelled']),
    reason,
  }),
  z.strictObject({ type: z.literal('add'), ...base, spec }),
  z.strictObject({
    type: z.literal('update'),
    ...out,
    spec,
    selected: z.int().min(0).max(1000000).optional(),
  }),
  z.strictObject({
    type: z.literal('file'),
    ...out,
    kind: z.enum(['Source', 'Reference', 'Preview', 'Final']),
    url,
    label: short,
    received: date,
    expiry: optionalDate,
  }),
  z.strictObject({
    type: z.literal('assign'),
    ...out,
    member: id,
    quantity: qty,
    due: date,
  }),
  z.strictObject({
    type: z.literal('replace'),
    ...task,
    member: id,
    due: date,
    reason,
  }),
  z.strictObject({ type: z.literal('release'), ...task, reason }),
  z.strictObject({ type: z.literal('start'), ...task }),
  z.strictObject({
    type: z.literal('submit'),
    ...task,
    quantity: qty,
    preview: link,
    notes: text.default(''),
  }),
  z.strictObject({ type: z.literal('accept'), ...task, quantity: qty }),
  z.strictObject({ type: z.literal('return'), ...task, reason }),
  z.strictObject({
    type: z.literal('review'),
    ...batch,
    reason,
    preview: link,
  }),
  z.strictObject({
    type: z.literal('revise'),
    ...batch,
    reason,
    due: date,
    member: id,
    charge: amount.optional(),
    agreement: z.enum(['Proposed', 'Agreed']).optional(),
  }),
  z.strictObject({ type: z.literal('approve'), ...batch, ...proof }),
  z.strictObject({
    type: z.literal('deliver'),
    ...batch,
    approval: z.strictObject(proof).optional(),
    recipient: short,
    delivered: date,
    final: link,
    offline: short.optional(),
  }),
]);

export type Op = z.infer<typeof operation>;
