import { z } from 'zod';
import { draftBody, recordInput, revision, uuid } from './content.js';

const target = { id: uuid, revision };
const addressed = z.strictObject(target);
export const websiteCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), ...recordInput.shape }),
  z.strictObject({
    action: z.literal('save'),
    ...target,
    name: recordInput.shape.name,
    body: draftBody,
  }),
  z.strictObject({ action: z.literal('discard'), ...target }),
  z.strictObject({ action: z.literal('restore'), ...target, from: revision }),
  z.strictObject({ action: z.literal('unpublish'), ...target }),
  z.strictObject({ action: z.literal('archive'), ...target }),
  z.strictObject({
    action: z.literal('prepare'),
    include: z.array(addressed).max(750),
    remove: z.array(addressed).max(750),
  }),
  z.strictObject({ action: z.literal('prepare-rollback'), release: uuid }),
  z.strictObject({
    action: z.literal('activate-local'),
    release: uuid,
    artifact: z.string().regex(/^[a-f0-9]{64}$/),
  }),
]);
export type WebsiteCommand = z.infer<typeof websiteCommand>;
export const submission = z.strictObject({
  requestId: uuid,
  command: websiteCommand,
});
