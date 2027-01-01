import assert from 'node:assert/strict';
import { lstat, readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Job } from './jobs.js';
import { approval } from './jobs.js';
import type { authorized } from './activation.js';
import { inputFor } from './build.js';
import { type Envelope, stagingOnly } from './hostedBuild.js';
import { validate } from './validate.js';
import { digest } from '../publication.js';
import type { R2Activation } from './r2Activation.js';

// Called inside the trusted job coordinator after a lease-fenced authorized() read.
// Keep the actor, database IDs, request keys and lease outside the build boundary.
export function envelopeFor(
  job: Job,
  approved: Awaited<ReturnType<typeof authorized>>,
  env: NodeJS.ProcessEnv,
): Envelope {
  stagingOnly(env);
  const { source, release, checksum, approval: pin } = job;
  assert(
    job.locked &&
      job.lease &&
      job.until &&
      job.until > new Date() &&
      job.stage === 'building',
  );
  assert(source.environment === 'staging-noindex');
  const { history, entries, brand } = approved;
  assert.equal(pin, approval(checksum, history, brand, source));
  return {
    job: { release, source, checksum, approval: pin },
    input: inputFor(job, entries, brand),
    history,
  };
}

// The transport supplies a fresh, private directory containing only a bounded
// regular-file site tree and the submitted manifest. Never run the uploaded JS.
export async function reviewCandidate(dir: string, expected: Envelope) {
  const { job, input, history } = expected;
  assert(job.source.environment === 'staging-noindex');
  assert.equal(
    job.approval,
    approval(job.checksum, history, input.identity, job.source),
  );
  const path = join(dir, 'manifest.json');
  const stat = await lstat(path);
  assert(
    stat.isFile() &&
      stat.size <= 4 * 1024 * 1024 &&
      (await lstat(join(dir, 'site'))).isDirectory(),
  );
  const submitted = JSON.parse(await readFile(path, 'utf8'));
  const raw = join(dir, 'input.json');
  await writeFile(raw, JSON.stringify(input), { flag: 'wx', mode: 0o600 });
  try {
    const rebuilt = await validate(dir, job, input, history);
    assert.equal(new Date(submitted.created).toISOString(), submitted.created);
    rebuilt.created = submitted.created;
    assert.deepEqual(submitted, rebuilt);
    return { manifest: rebuilt, artifact: digest(rebuilt) };
  } finally {
    await unlink(raw);
  }
}

// The coordinating service owns the durable job CAS, not the build container.
// Resume ambiguous writes by observation only. A prior selection is never
// interpreted as permission to retry a timed-out activation.
export async function deliverCandidate(
  job: Job,
  candidate: Awaited<ReturnType<typeof reviewCandidate>>,
  provider: R2Activation,
  load: (path: string) => Promise<Uint8Array>,
  record: (stage: 'activating' | 'verified' | 'reconcile') => Promise<void>,
) {
  assert.equal(job.artifact, candidate.artifact);
  const m = candidate.manifest;
  const initial = job.stage === 'ready';
  if (initial) {
    await provider.upload(job, m, load);
    await record('activating');
  } else assert(job.stage === 'reconcile' || job.stage === 'activating');
  try {
    if (initial) await provider.activate(job, m);
    await provider.verify(job, m);
    // The callback must atomically fence the job and finalize CMS state before acknowledgement.
    await record('verified');
  } catch (error) {
    await record('reconcile');
    throw error;
  }
}
