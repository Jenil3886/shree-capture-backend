import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execute, type Input } from './build.js';
import { sha, type Manifest } from './storage.js';
import { validate } from './validate.js';
import { approval, type Job } from './jobs.js';

export function stagingOnly(env: Record<string, string | undefined>) {
  assert(
    env.PUBLISH_TARGET === 'staging' &&
      env.PUBLISH_ENABLED === '1' &&
      env.NODE_ENV === 'production',
  );
  assert(
    !Object.keys(env).some((k) =>
      /MONGO|DATABASE|FIXTURE|SYNTHETIC|^VITE_|^SHREE_/i.test(k),
    ),
  );
}
// Only the broker can supply the envelope hash. No account, cookie or DB connection goes to the runner.
export type Envelope = {
  job: Pick<Job, 'release' | 'approval' | 'source' | 'checksum'>;
  input: Input;
  history: Manifest['history'];
};
export async function buildApproved(
  raw: Buffer,
  env: NodeJS.ProcessEnv,
  source: string,
  dependencies: string,
  scratch: string,
) {
  stagingOnly(env);
  assert(
    raw.length <= 8 * 1024 * 1024 && sha(raw) === env.PUBLISH_ENVELOPE_SHA256,
  );
  const { job, input, history }: Envelope = JSON.parse(raw.toString());
  assert(
    job.source.environment === 'staging-noindex' &&
      job.source.revision === env.PUBLISH_REVISION &&
      /^[0-9a-f]{40}$/.test(job.source.revision),
  );
  assert(
    input.release === job.release &&
      job.source.tree === env.PUBLISH_TREE &&
      job.source.lock === env.PUBLISH_LOCK &&
      job.source.runtime === process.version,
  );
  assert.equal(
    job.approval,
    approval(job.checksum, history, input.identity, job.source),
  );
  const dir = await mkdtemp(join(scratch, 'build-'));
  try {
    await execute(
      job,
      input,
      dir,
      source,
      dependencies,
      AbortSignal.timeout(100000),
    );
    const manifest = await validate(dir, job, input, history);
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest), {
      flag: 'wx',
    });
    await rm(join(dir, 'input.json'));
    return dir;
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}
export async function runContainer() {
  const dir = await buildApproved(
    await readFile('/approval/job.json'),
    process.env,
    '/approved/site',
    '/approved/node_modules',
    '/scratch',
  );
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(
    '/usr/bin/tar',
    ['-cf', '-', 'manifest.json', 'site'],
    {
      cwd: dir,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: {},
      timeout: 20000,
    },
  );
  assert.equal(result.status, 0);
}
