import assert from 'node:assert/strict';
import type { Activation } from './activation.js';
import type { Job } from './jobs.js';
import type { Manifest } from './storage.js';
import { stagingOnly } from './hostedBuild.js';
import {
  bytes,
  checksum,
  pointerKey,
  prefix,
  readPointer,
  receipt,
  retrieve,
  type Reader,
  type Pointer,
} from './gateway.js';

// Private broker transport. Each operation maps to one R2 binding operation.
// Never expose the writer to the build container or HTTP gateway.
export interface Bucket extends Reader {
  put(
    key: string,
    data: Uint8Array,
    options: { onlyIf: { etagMatches: string } | { etagDoesNotMatch: string } },
  ): Promise<{ etag: string } | null>;
}
async function bounded<T>(pending: Promise<T>) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Provider timeout')), 15000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
type Probe = (path: string) => Promise<Response>;
type Dependencies = {
  bucket: Bucket;
  // Trusted broker re-reads the durable approval, epoch, active lease, media and independently validated manifest.
  authorize: (job: Job, hash: string) => Promise<boolean>;
  candidate: (ptr: Pointer) => Probe;
  publicRead: Probe;
  approvedPriorAssets?: (job: Job) => Promise<Record<string, string>>;
};
async function immutable(
  bucket: Bucket,
  key: string,
  data: Uint8Array,
  expected: string,
) {
  assert.equal(await checksum(data), expected);
  await bucket.put(key, data, { onlyIf: { etagDoesNotMatch: '*' } });
  await retrieve(bucket, key, expected);
}
async function mark(bucket: Bucket, hash: string, state: string) {
  const value = bytes({ hash, state });
  await immutable(
    bucket,
    prefix(hash) + 'events/' + state,
    value,
    await checksum(value),
  );
}
export class R2Activation implements Activation {
  constructor(
    private readonly deps: Dependencies,
    env: NodeJS.ProcessEnv,
  ) {
    stagingOnly(env);
    const { bucket } = deps;
    this.deps = {
      ...deps,
      bucket: {
        get: (key) => bounded(bucket.get(key)),
        put: (key, data, options) => bounded(bucket.put(key, data, options)),
      },
    };
    assert.equal(env.PUBLISH_ARCHIVE, 'shree-staging-publications');
  }
  async current() {
    return (await readPointer(this.deps.bucket))?.value.release ?? null;
  }
  private async check(job: Job, m: Manifest) {
    assert(
      job.source.environment === 'staging-noindex' &&
        m.release === job.release &&
        m.approval === job.approval &&
        m.checksum === job.checksum,
    );
    assert.deepEqual(m.source, job.source);
    const hash = await checksum(bytes(m));
    assert.equal(job.artifact, hash);
    return hash;
  }
  async upload(
    job: Job,
    m: Manifest,
    load: (file: string) => Promise<Uint8Array>,
  ) {
    const hash = await this.check(job, m),
      { bucket, authorize } = this.deps;
    assert(await authorize(job, hash));
    const root = prefix(hash);
    let size = 0;
    for (const [file, sum] of Object.entries(m.files)) {
      assert(
        !file
          .split('/')
          .some((x) => !x || x.startsWith('.') || x.includes('\\')),
      );
      const blob = await load(file);
      size += blob.length;
      await immutable(bucket, root + 'site/' + file, blob, sum);
    }
    assert.equal(size, m.bytes);
    await immutable(bucket, root + 'manifest.json', bytes(m), hash);
    await mark(bucket, hash, 'validated');
  }
  private async probe(read: Probe, m: Manifest, hash: string) {
    const inspect = async (
      path: string,
      status: number,
      file?: string,
      location?: string,
    ) => {
      const res = await bounded(read(path));
      assert.equal(res.status, status);
      assert.equal(res.headers.get('x-website-release'), m.release);
      assert.equal(res.headers.get('x-website-artifact'), hash);
      assert(res.headers.get('x-robots-tag')?.includes('noindex'));
      if (location) assert.equal(res.headers.get('location'), location);
      if (file)
        assert.equal(
          await checksum(new Uint8Array(await bounded(res.arrayBuffer()))),
          m.files[file],
        );
    };
    for (const path of m.routes)
      await inspect(
        path,
        200,
        path === '/' ? 'index.html' : path.slice(1) + '/index.html',
      );
    for (const rule of m.history)
      await inspect(
        rule.from,
        rule.to ? 308 : 410,
        undefined,
        rule.to ?? undefined,
      );
    for (const file of ['robots.txt', 'sitemap.xml'])
      await inspect('/' + file, 200, file);
    for (const path of ['/packages/shared', '/studio/login'])
      await inspect(path, 200, path.slice(1) + '/index.html');
    await inspect('/__unknown__', 404, '404.html');
  }
  async activate(job: Job, m: Manifest) {
    const hash = await this.check(job, m),
      { bucket, authorize, candidate } = this.deps;
    const old = await readPointer(bucket);
    if (old?.value.hash === hash) return this.verify(job, m);
    assert.equal(old?.value.release ?? null, job.previous);
    assert(await authorize(job, hash));
    await mark(bucket, hash, 'requested');
    await mark(bucket, hash, 'processing');
    assert.deepEqual(await receipt(bucket, hash), m);
    for (const [path, sum] of Object.entries(m.files))
      await retrieve(bucket, prefix(hash) + 'site/' + path, sum);
    const ptr: Pointer = {
      release: m.release,
      hash,
      retained: (await this.deps.approvedPriorAssets?.(job)) ?? {},
      previous: old ? [old.value.hash, ...old.value.previous].slice(0, 5) : [],
    };
    await mark(bucket, hash, 'candidate');
    await this.probe(candidate(ptr), m, hash);
    await mark(bucket, hash, 'independent-check-passed');
    assert(await authorize(job, hash));
    // A timeout may mean success. Reconciliation reads the pointer and probes without another PUT.
    assert(
      await bucket.put(pointerKey, bytes(ptr), {
        onlyIf: old ? { etagMatches: old.etag } : { etagDoesNotMatch: '*' },
      }),
    );
  }
  async verify(job: Job, m: Manifest) {
    const hash = await this.check(job, m),
      { bucket, publicRead } = this.deps;
    const current = await readPointer(bucket);
    assert.equal(current?.value.hash, hash);
    await this.probe(publicRead, m, hash);
    assert.equal((await readPointer(bucket))?.etag, current?.etag);
    await mark(bucket, hash, 'confirmed');
  }
}
