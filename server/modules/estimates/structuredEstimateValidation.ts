import { packageSource } from '../packages/samplePackageModel.js';
import { z } from 'zod';
import { catalogSchema, costsSchema, estimateSchema, estimateDraftSchema, id, invalid, name } from './structuredEstimate.js';

export const request = z.strictObject({
  requestId: id,
  id: id.optional(),
  revision: z.int().nonnegative(),
});

const clientSchema = z.strictObject({
  name,
  phone: z.string().trim().max(160),
  couple: z.string().trim().max(160),
  address: z.string().trim().max(4000),
});

export const recoveryScope = z
  .string()
  .max(136)
  .refine((value) => {
    const [kind, first, second, sample, ...rest] = value.split(':');
    const optionalId = (part: string | undefined) =>
      part === '_' || id.safeParse(part).success;
    return (
      !rest.length &&
      (kind === 'quote'
        ? id.safeParse(first).success &&
          second === undefined &&
          sample === undefined
        : kind === 'new' &&
          optionalId(first) &&
          optionalId(second) &&
          (sample === undefined ||
            (/^.+\.[1-9]\d*$/.test(sample) &&
              id.safeParse(sample.split('.')[0]).success)))
    );
  });

export const checkpoint = z.strictObject({
  clientId: z.union([id, z.literal('')]),
  client: z.strictObject({
    name: z.string().max(160),
    phone: z.string().max(160),
    couple: z.string().max(160),
    address: z.string().max(4000),
  }),
  estimate: estimateDraftSchema,
  expectedRevision: z.int().nonnegative(),
  sourceVersion: z.int().positive().optional(),
  submitId: id.optional(),
});

export const draftWrite = z.strictObject({
  owner: z.string().max(200),
  scope: recoveryScope,
  previous: id.nullable(),
  revision: id,
  snapshot: checkpoint.nullable(),
});

const finalDraft = z.strictObject({
  owner: z.string().max(200),
  scope: recoveryScope,
  revision: id,
});

export const saveSchema = request.extend({
  basedOn: z.int().positive().optional(),
  sourcePackage: packageSource.optional(),
  clientId: id.optional(),
  leadId: id.optional(),
  client: clientSchema,
  estimate: estimateSchema,
  draft: finalDraft.optional(),
});

export const catalogWrite = request.extend({
  value: catalogSchema,
  costReference: z.string().trim().max(500).optional(),
  approveCapability: z.literal(true).optional(),
  approveTimeline: z.literal(true).optional(),
  confirmOperation: z.literal(true).optional(),
  privacyReference: z.string().trim().min(1).max(400).optional(),
});

export const costWrite = request.extend({ rows: costsSchema });

export function parse<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    invalid(issue.path.join('.') + ' · ' + issue.message);
  }
  return result.data;
}
