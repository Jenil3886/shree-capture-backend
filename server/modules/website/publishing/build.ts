import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, dirname } from 'node:path';
import { writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { digest, releaseManifest, validateRelease } from '../publication.js';
import type { ReleaseEntry } from '../storage.js';
import { inventory } from './storage.js';
import type { Job } from './jobs.js';

export function inputFor(job: Job, entries: ReleaseEntry[], identity: object) {
  assert(entries.length <= 100);
  validateRelease(entries);
  const rows = releaseManifest(entries);
  assert(digest(rows) === job.checksum);
  const records = rows.filter((r) => r.body.layoutVersion === 1);
  assert(records.length === rows.length);
  return {
    release: job.release,
    identity,
    entries: Object.fromEntries(
      rows
        .filter((r) =>
          ['home', 'about', 'enquiry', 'navigation', 'footer'].includes(r.kind),
        )
        .map((r) => [r.kind, r]),
    ),
    records: Object.fromEntries(records.map((r) => [r.id, r])),
    pages: Object.fromEntries(
      records
        .filter(
          (r) =>
            r.path &&
            (!['category', 'gallery'].includes(r.kind) ||
              r.body.presentation?.standalone),
        )
        .map((r) => [r.path!, r]),
    ),
  };
}
export type Input = ReturnType<typeof inputFor>;
export async function execute(
  job: Pick<Job, 'source' | 'approval' | 'release' | 'checksum'>,
  input: Input,
  dir: string,
  source: string,
  dependencies: string,
  signal: AbortSignal,
) {
  const { files } = await inventory(source);
  assert(
    job.source.tree === digest(files) &&
      job.source.runtime === process.version &&
      job.source.lock === files['package-lock.json'],
  );
  const file = join(dir, 'input.json');
  await writeFile(file, JSON.stringify(input), { flag: 'wx' });
  const cwd = join(dir, 'work');
  await mkdir(cwd, { mode: 0o700 });
  const { cp } = await import('node:fs/promises');
  await cp(source, cwd, { recursive: true });
  assert(digest((await inventory(cwd)).files) === job.source.tree);
  await symlink(dependencies, join(cwd, 'node_modules'), 'dir');
  try {
    await promisify(execFile)(
      process.execPath,
      [
        '--max-old-space-size=768',
        join(dependencies, 'vite/bin/vite.js'),
        'build',
        '--outDir',
        join(dir, 'site'),
      ],
      {
        cwd,
        signal,
        killSignal: 'SIGKILL',
        timeout: 90000,
        maxBuffer: 1024 * 1024,
        env: {
          PATH: dirname(process.execPath),
          TMPDIR: cwd,
          HOME: cwd,
          UV_THREADPOOL_SIZE: '2',
          RAYON_NUM_THREADS: '2',
          VITE_API_BASE_URL: '/api',
          VITE_SITE_ENV: 'staging',
          ...(job.source.environment === 'staging-noindex'
            ? {
                VITE_SITE_URL: 'https://shreecapture.onrender.com',
                VITE_PUBLIC_SITE_URL: 'https://shreecapture.onrender.com',
                VITE_STUDIO_URL: 'https://studio-shreecapture.onrender.com',
                VITE_PORTFOLIO_EDITOR_URL:
                  'https://studio-shreecapture.onrender.com/portfolio/',
              }
            : {}),
          SHREE_CMS_RELEASE_FILE: file,
        },
      },
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
