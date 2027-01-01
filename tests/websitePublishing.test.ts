import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest } from '../server/modules/website/publication.js';
import {
  inventory,
  LocalStore,
  sha,
  type Manifest,
} from '../server/modules/website/publishing/storage.js';
import {
  approval,
  transition,
  type Job,
  type Source,
} from '../server/modules/website/publishing/jobs.js';
const source: Source = {
  revision: 'a'.repeat(40),
  tree: 'tree',
  lock: 'lock',
  runtime: process.version,
  environment: 'local-noindex',
};
test('approval binds route history, identity and dependency snapshot', () => {
  const original = approval('content', [], {}, source);
  assert.notEqual(original, approval('content', [], { name: 'New' }, source));
  assert.notEqual(
    original,
    approval('content', [{ from: '/story/previous', to: null }], {}, source),
  );
  assert.notEqual(
    original,
    approval('content', [], {}, { ...source, lock: 'changed' }),
  );
  assert.equal(transition('reconcile', 'worker').$set.locked, true);
  assert.equal(transition('failed', 'worker').$set.locked, false);
});
test('verified release checks every asset and refuses symlinks and unexpected files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'publisher-store-'));
  try {
    const folder = randomUUID(),
      store = new LocalStore(root),
      temp = join(root, 'work');
    await mkdir(join(temp, 'site'), { recursive: true });
    await writeFile(join(temp, 'input.json'), '{}');
    await writeFile(join(temp, 'site', 'bundle.js'), 'original');
    const manifest: Manifest = {
      ...(await inventory(join(temp, 'site'))),
      release: randomUUID(),
      source,
      checksum: 'test',
      routes: [],
      history: [],
      metadata: {},
      approval: 'test',
      created: new Date().toISOString(),
      inputHash: sha(Buffer.from('{}')),
    };
    const job = {
      folder,
      release: manifest.release,
      approval: 'test',
      artifact: await store.save(temp, folder, manifest),
    } as Job;
    assert.equal(job.artifact, digest(await store.check(job)));
    const site = join(store.path(folder), 'site');
    await writeFile(join(site, 'bundle.js'), 'tampered');
    await assert.rejects(store.check(job));
    await writeFile(join(site, 'bundle.js'), 'original');
    await writeFile(join(site, 'unknown.txt'), 'new');
    await assert.rejects(store.check(job));
    await symlink(join(site, 'bundle.js'), join(site, 'shortcut'));
    await assert.rejects(inventory(site));
    assert.throws(() => store.path('../private'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
