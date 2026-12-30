import { z } from 'zod';

export const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9_-]+$/);

const search = z
  .string()
  .max(300)
  .refine((value) => !value.includes('\0'))
  .default('');

export const directory = z.strictObject({
  q: search,
  after: identifier.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

const page = z.coerce.number().int().min(1).max(100000).default(1);

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .or(z.literal(''))
  .default('');

export const profile = z.strictObject({
  credits: z.literal('1').optional(),
  jobs: page,
  projectPage: z.coerce.number().int().min(1).max(100000).optional(),
  bookings: page,
  estimates: page,
  payments: page,
  invoices: page,
  events: page,
  q: search,
  project: identifier.or(z.literal('')).default(''),
  mode: z.string().max(80).default(''),
  from: date,
  to: date,
  exportPage: z.coerce.number().int().min(1).max(100000).optional(),
});

const size = 25;

export function section<T>(items: T[], n: number) {
  return items.slice((n - 1) * size, n * size);
}

export const filter = (input: string, cond: object) => ({
  $filter: { input: { $ifNull: [input, []] }, as: 'row', cond },
});
