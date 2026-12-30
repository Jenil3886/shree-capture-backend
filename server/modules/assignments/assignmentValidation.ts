import { z } from 'zod';
import { statuses } from './assignmentModel.js';

export const id = z.uuid(),
  reason = z.string().trim().min(1).max(300);

export const scope = z.strictObject({
  kind: z.enum(['booking', 'shoot']),
  projectId: id,
  eventId: id.optional(),
});

const brief = {
  role: z.string().trim().min(1).max(64),
  leadMinutes: z.int().min(0).max(1440).default(0),
  responsibilities: z.string().trim().max(500).default(''),
  notes: z.string().trim().max(1000).default(''),
};

const base = { id, revision: z.int().positive() };

const op = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('create'),
    scope,
    ...brief,
    memberId: id.optional(),
  }),
  z.strictObject({ type: z.literal('edit'), ...base, ...brief }),
  z.strictObject({ type: z.literal('assign'), ...base, memberId: id }),
  z.strictObject({
    type: z.literal('replace'),
    ...base,
    memberId: id,
    reason,
    accepted: z.array(id).optional(),
    compatible: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('cancel'), ...base, reason }),
  z.strictObject({
    type: z.literal('advance'),
    ...base,
    status: z.enum(statuses),
    reason: reason.optional(),
    compatible: z.boolean().optional(),
  }),
]);

export const command = z.strictObject({ requestId: id, operation: op });

export type Operation = z.infer<typeof op>;

export const filters = z.strictObject({
  page: z
    .string()
    .regex(/^[1-9]\d{0,5}$/)
    .default('1')
    .transform(Number),
  size: z.enum(['10', '25', '50']).default('25').transform(Number),
  memberId: id.optional(),
  projectId: id.optional(),
  eventId: id.optional(),
  role: z.string().max(64).optional(),
  kind: z.enum(['booking', 'shoot', 'editing']).optional(),
  status: z.enum(statuses).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  view: z
    .enum([
      'Today',
      'Upcoming',
      'Overdue',
      'Unassigned',
      'In progress',
      'Completed',
    ])
    .optional(),
  q: z.string().max(100).optional(),
});
