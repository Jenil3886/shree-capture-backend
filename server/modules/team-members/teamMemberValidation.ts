import { templateRole } from '../iam/iamTemplates.js';
import { z } from 'zod';

const kinds = ['Internal', 'Freelancer', 'External collaborator'] as const;

const date = z.iso.date();

const tags = z
  .array(z.string().trim().min(1).max(64))
  .max(30)
  .transform((values) => [...new Set(values)]);

// Planning metadata only. Neither authentication nor invitation issuance reads this field.
export const responsibilities = z.strictObject({
  templates: z
    .array(z.string().max(64))
    .max(8)
    .refine(
      (ids) =>
        new Set(ids).size === ids.length &&
        ids.every((id) => !!templateRole(id)),
    ),
  roleId: z.uuid().optional(),
});

const details = z.strictObject({
  name: z.string().trim().min(1).max(300),
  type: z.enum(kinds),
  phone: z
    .string()
    .trim()
    .max(32)
    .regex(/^[+0-9() .-]*$/),
  email: z.union([z.email().max(254), z.literal('')]),
  joined: z.union([date, z.literal('')]),
  responsibilities: responsibilities.optional(),
  studioRole: z.string().max(64).optional(),
  roles: tags,
  skills: tags,
  notes: z.string().trim().max(2000),
  active: z.boolean(),
  unavailable: z
    .array(
      z.strictObject({ from: date, to: date }).refine((x) => x.from <= x.to),
    )
    .max(100),
});

export type Profile = z.infer<typeof details> & {
  _id: string;
  revision: number;
  photo?: string;
};

export const write = details.extend({
  revision: z.int().nonnegative(),
  photo: z.string().max(400000).optional(),
  editorSlot: z.boolean().optional(),
});

export const query = z.strictObject({
  q: z.string().trim().max(100).optional(),
  role: z.string().max(64).optional(),
  type: z.enum(kinds).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  date: date.optional(),
  availability: z.enum(['Available', 'Unavailable', 'Booked']).optional(),
  page: z
    .string()
    .regex(/^[1-9]\d{0,5}$/)
    .default('1')
    .transform(Number),
  size: z.enum(['10', '25', '50']).default('25').transform(Number),
});
