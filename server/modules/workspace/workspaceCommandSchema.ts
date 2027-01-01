import { businessProfileSchema } from '../settings/businessProfile.js';
import { businessContactSchema } from '../enquiries/businessContact.js';
import { paymentTriggerSchema } from '../estimates/estimatePayments.js';
import { crewRequirements, crewTotal, maxPositions } from '../bookings/crew.js';
import { z } from 'zod';

const id = z.uuid();

const short = z.string().trim().max(300);

const required = short.min(1);

const notes = z.string().trim().max(5000);

export const date = z.iso.date();

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

const money = z
  .number()
  .finite()
  .min(-1e8)
  .max(1e8)
  .refine(
    (n) => Math.abs(n * 100 - Math.round(n * 100)) < 0.00001,
    'Use up to two decimal places',
  );

const positive = money.refine((n) => n > 0);

const nonnegative = money.refine((n) => n >= 0);

export const stages = [
  'In editing',
  'Selections ready',
  'Design sent',
  'Approved',
  'Printing',
  'Delivered',
] as const;

const client = z.object({
  name: required,
  phone: short,
  couple: short,
  address: notes,
});

const timing = z.object({
  date,
  start: z.union([time, z.literal('')]).default(''),
  end: z.union([time, z.literal('')]).default(''),
  endDate: z.union([date, z.literal('')]).optional(),
  venue: short,
});

const coverage = z
  .array(z.enum(['Photography', 'Video', 'Drone']))
  .min(1)
  .max(3);

const event = timing.extend({ name: required, coverage });

const deliverableSelections = z
  .array(
    z.object({
      id,
      kind: z.enum([
        'Highlight Film',
        'Full Video',
        'Short Video',
        'Wedding Cinematic Film',
        'Raw Data',
        'Reels',
        'Edited Photos',
        'Photo Album',
        'Custom',
      ]),
      quantity: short.optional(),
      duration: short.optional(),
      resolution: z.enum(['Full HD', '4K']).optional(),
      functionCoverage: short.optional(),
      specificationsConfirmed: z.literal(true).optional(),
      photoCount: short.optional(),
      size: short.optional(),
      pages: short.optional(),
      name: short.optional(),
    }),
  )
  .max(50)
  .transform((items) =>
    items.filter((item) => item.kind !== 'Custom' || item.name?.trim()),
  )
  .refine(
    (items) =>
      new Set(items.map((item) => item.id)).size === items.length &&
      new Set(
        items.filter((item) => item.kind !== 'Custom').map((item) => item.kind),
      ).size === items.filter((item) => item.kind !== 'Custom').length,
    'Duplicate deliverables are not allowed.',
  );

const version = z.object({
  paymentTerms: z
    .array(
      z.object({
        id: z.union([id, z.enum(['advance', 'event', 'delivery'])]),
        name: required,
        mode: z.enum(['fixed', 'percentage', 'remaining']),
        paymentTrigger: paymentTriggerSchema.optional(),
        value: z.number().int().nonnegative().max(10000000000),
      }),
    )
    .max(24)
    .optional(),
  events: z
    .array(event.extend({ crewRequirements: crewRequirements.optional() }))
    .min(1)
    .max(100)
    .refine(
      (events) => crewTotal(events) <= maxPositions,
      'An estimate can have at most 250 crew positions.',
    ),
  deliverables: z.array(required).max(50),
  deliverableSelections: deliverableSelections
    .superRefine((items, ctx) => {
      items.forEach((item, index) => {
        if (
          item.kind !== 'Custom' &&
          item.kind !== 'Edited Photos' &&
          item.quantity &&
          !/^0*[1-9][0-9]*$/.test(item.quantity)
        ) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'quantity'],
            message: 'Enter a whole number of at least 1.',
          });
        }
      });
    })
    .optional(),
  price: nonnegative,
  extras: nonnegative,
  chargeableExtras: z
    .array(z.object({ label: required, value: nonnegative }))
    .max(50)
    .optional(),
  discount: nonnegative,
  terms: notes,
  change: notes,
});

const settings = z.object({
  businessContact: businessContactSchema.optional(),
  businessProfile: businessProfileSchema.optional(),
  name: required,
  contacts: notes,
  email: z.union([z.email(), z.literal('')]),
  address: notes,
  terms: notes,
  quotationValidityDays: z.number().int().min(1).max(365).optional(),
  estimatePrefix: short.min(1).max(32),
  orderPrefix: short.min(1).max(32),
  receiptPrefix: short.min(1).max(32),
  billPrefix: short.min(1).max(32),
  packages: z
    .array(
      z.object({
        id,
        name: required,
        price: nonnegative,
        deliverableSelections: deliverableSelections.optional(),
      }),
    )
    .max(100),
  team: z
    .array(
      z.object({
        id,
        name: required,
        role: z.enum(['Owner', 'Editor', 'Freelancer']),
      }),
    )
    .max(100),
});

export const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('client.create'), client }),
  z.strictObject({
    type: z.literal('client.updateContact'),
    id,
    contact: client.pick({ name: true, phone: true, address: true }).strict(),
  }),
  z.object({
    type: z.literal('lead.create'),
    client: client.optional(),
    clientId: id.optional(),
    source: z.enum(['WhatsApp', 'Phone', 'Walk-in']),
    request: required,
    city: short.optional(),
    followup: date,
  }),
  z.object({
    type: z.literal('lead.followup'),
    id,
    followup: date,
    note: notes,
  }),
  z.object({
    type: z.literal('quote.save'),
    baseVersion: z.number().int().nonnegative().optional(),
    id: id.optional(),
    clientId: id.optional(),
    leadId: id.optional(),
    client,
    version,
  }),
  z.strictObject({
    type: z.literal('quote.accept'),
    recordOnly: z.literal(true).optional(),
    advancePayments: z.array(id).max(100).optional(),
    advanceException: z.string().trim().max(280).optional(),
    id,
    version: z.number().int().positive(),
    clientAccepted: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal('quote.issue'),
    separateBookingConfirmation: z.literal(true).optional(),
    id,
    version: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('booking.change'),
    id,
    reason: required,
    change: z.discriminatedUnion('kind', [
      timing.extend({ kind: z.literal('schedule'), eventId: id }),
      z.object({ kind: z.literal('coverage'), eventId: id, coverage }),
      z.object({ kind: z.literal('cancel') }),
    ]),
  }),
  z.object({ type: z.literal('booking.complete'), id }),
  z.object({ type: z.literal('shoot.create'), clientId: id, event }),
  z.object({ type: z.literal('shoot.reschedule'), id, schedule: timing }),
  z.object({
    type: z.literal('shoot.crew'),
    id,
    crew: z.array(required).max(100),
  }),
  z.object({
    type: z.literal('delivery.update'),
    bookingId: id,
    id,
    owner: short,
    due: z.union([date, z.literal('')]),
    selected: z.number().int().min(0).max(100000),
    stage: z.enum(stages),
  }),
  z.object({
    type: z.literal('payment.record'),
    bookingId: id,
    milestoneId: z.union([id, z.enum(['advance', 'event', 'delivery'])]),
    amount: money,
    date,
    mode: z.enum(['UPI', 'Bank Transfer', 'Cash', 'Card']),
    note: notes,
    kind: z.enum(['Payment', 'Correction', 'Refund']),
  }),
  z.object({
    type: z.literal('expense.create'),
    jobId: id.optional(),
    reference: z.string().trim().max(300).optional(),
    bookingId: z.union([id, z.literal('')]),
    vendor: required,
    category: required,
    total: positive,
    date,
  }),
  z.object({ type: z.literal('expense.pay'), id, amount: positive, date }),
  z.object({ type: z.literal('bill.issue'), id }),
  z.object({ type: z.literal('settings.save'), settings }),
]);

export type WorkspaceCommand = z.infer<typeof commandSchema>;
