import {
  errorDetails,
  serviceFailure,
  serviceLog,
} from '../../infrastructure/logging/serviceLog.js';
import { randomUUID } from 'node:crypto';
import { type ClientSession } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import { canonical, checksum, templateVersion } from './quotationContent.js';
import {
  validatePdf,
  type QuotationRuntime,
} from '../../infrastructure/documents/quotationArtifacts.js';
import { type Issue } from './quotationRepository.js';

export function quotationArtifactWorker(
  c: StudioCollections,
  runtime: QuotationRuntime,
  now: () => Date,
  transaction: <T>(fn: (session: ClientSession) => Promise<T>) => Promise<T>,
  recordReady: (issue: Issue, session: ClientSession) => Promise<void>,
) {
  async function processArtifact(key: string) {
    const lease = randomUUID();
    const started = now();
    const artifact = await c.quoteArtifacts.findOneAndUpdate(
      {
        _id: key,
        $or: [
          { state: 'pending' },
          { state: 'processing', leaseUntil: { $lte: started } },
        ],
      },
      {
        $set: {
          state: 'processing',
          lease,
          leaseUntil: new Date(+started + 120000),
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after' },
    );
    if (!artifact) return;
    try {
      const issue = await c.quoteIssues.findOne({ _id: key });
      if (!issue || checksum(canonical(issue.content)) !== issue.checksum)
        throw new Error('Invalid issued content.');
      // Recover the already uploaded object before considering a new render.
      let stored = await runtime.storage.find(artifact.key);
      let expected = artifact.expectedChecksum;
      if (!stored) {
        if (
          (artifact.templateVersion !== templateVersion &&
            artifact.templateVersion !== 'shree-editorial-5' &&
            artifact.templateVersion !== 'shree-editorial-6' &&
            artifact.templateVersion !== 'shree-editorial-7' &&
            artifact.templateVersion !== 'shree-editorial-8') ||
          artifact.templateVersion !== issue.content.templateVersion ||
          runtime.renderer.version !== artifact.rendererVersion
        )
          throw new Error('The pinned renderer is unavailable.');
        const bytes = await runtime.renderer.render(issue.content);
        validatePdf(bytes);
        expected = checksum(bytes);
        const reserved = await c.quoteArtifacts.updateOne(
          { _id: key, lease, state: 'processing' },
          { $set: { expectedChecksum: expected } },
        );
        if (!reserved.matchedCount) return;
        stored = await runtime.storage.putOnce(artifact.key, bytes);
      }
      if (!expected) throw new Error('Archived object provenance is missing.');
      validatePdf(stored.bytes, expected);
      const digest = expected;
      const readback = await runtime.storage.read(artifact.key, stored.version);
      validatePdf(readback, digest);
      await runtime.beforeArtifactCommit?.();
      await transaction(async (session) => {
        const completed = await c.quoteArtifacts.updateOne(
          { _id: key, lease, state: 'processing' },
          {
            $set: {
              state: 'ready',
              objectVersion: stored.version,
              checksum: digest,
              byteCount: readback.length,
              mime: 'application/pdf',
              createdAt: now(),
            },
            $unset: { lease: '', leaseUntil: '' },
          },
          { session },
        );
        if (completed.modifiedCount) await recordReady(issue, session);
      });
    } catch (error) {
      serviceFailure('warn', 'artifact.processing.failure', error, {
        operationId: lease,
      });
      await c.quoteArtifacts.updateOne(
        { _id: key, lease },
        {
          $set: { state: 'failed' },
          $unset: { lease: '', leaseUntil: '' },
        },
      );
    }
  }
  // Keep queued work in MongoDB and claim it only when this process is free.
  // The existing lease still prevents two processes from publishing one artifact.
  let draining: Promise<void> | undefined;
  let requested = false;
  let stopped = false;
  async function recoverPending() {
    if (stopped) return;
    requested = true;
    draining ??= (async () => {
      try {
        while (requested && !stopped) {
          requested = false;
          const job = await c.quoteArtifacts.findOne(
            {
              $or: [
                { state: 'pending' },
                { state: 'processing', leaseUntil: { $lte: now() } },
              ],
            },
            { projection: { _id: 1 } },
          );
          if (job && !stopped) {
            await processArtifact(job._id);
            requested = true;
          }
        }
      } finally {
        draining = undefined;
      }
    })();
    await draining;
  }

  function kickArtifacts() {
    void recoverPending().catch((error: unknown) =>
      serviceLog('warn', 'artifact.recovery.failure', errorDetails(error)),
    );
  }

  function stopArtifacts() {
    stopped = true;
  }

  return { processArtifact, kickArtifacts, stopArtifacts };
}
