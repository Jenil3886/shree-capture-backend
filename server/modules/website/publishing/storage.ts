import { createHash } from 'node:crypto';
import {
  readdir,
  readFile,
  stat,
  rename,
  writeFile,
  cp,
  lstat,
} from 'node:fs/promises';
import { join, relative } from 'node:path';
import assert from 'node:assert/strict';
import { digest } from '../publication.js';
import type { Job, Source } from './jobs.js';

export const sha = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
export async function inventory(root: string) {
  const files: Record<string, string> = {};
  let bytes = 0;
  async function visit(dir: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      const file = join(dir, item.name);
      assert(!item.name.startsWith('.') && !item.isSymbolicLink());
      if (item.isDirectory()) {
        await visit(file);
        continue;
      }
      assert(
        item.isFile() && !/\.(pem|key|map|env|sqlite|bak)$/i.test(item.name),
      );
      const size = (await stat(file)).size;
      bytes += size;
      assert(size <= 32 * 1024 * 1024 && bytes <= 320 * 1024 * 1024);
      files[relative(root, file)] = sha(await readFile(file));
    }
  }
  await visit(root);
  assert(Object.keys(files).length <= 12000);
  return { files, bytes };
}
export async function snapshot(
  root: string,
  target: string,
  revision: string,
): Promise<Source> {
  assert(/^[a-f0-9]{40}$/.test(revision));
  for (const name of [
    'src',
    'public',
    'scripts',
    'package.json',
    'package-lock.json',
    'vite.config.ts',
    'index.html',
    'tsconfig.json',
    'tsconfig.app.json',
    'tsconfig.node.json',
    'postcss.config.js',
    'tailwind.config.js',
  ]) {
    const from = join(root, name);
    assert(!(await lstat(from)).isSymbolicLink());
    await cp(from, join(target, name), {
      recursive: true,
      filter: (path) => !path.endsWith('/.DS_Store'),
      errorOnExist: true,
      force: false,
    });
  }
  const { files } = await inventory(target);
  return {
    revision,
    tree: digest(files),
    lock: files['package-lock.json'],
    runtime: process.version,
    environment: 'local-noindex',
  };
}
export interface Manifest {
  release: string;
  approval: string;
  source: Source;
  checksum: string;
  created: string;
  files: Record<string, string>;
  bytes: number;
  routes: string[];
  history: { from: string; to: string | null; contentId: string }[];
  metadata: Record<string, object>;
  inputHash: string;
}
export interface ArtifactStore {
  save(temp: string, folder: string, data: Manifest): Promise<string>;
  check(job: Job): Promise<Manifest>;
}
export class LocalStore implements ArtifactStore {
  constructor(readonly root: string) {}
  path(id: string) {
    assert(/^[a-f0-9-]{36}$/.test(id));
    return join(this.root, id);
  }
  async save(temp: string, folder: string, data: Manifest) {
    await writeFile(join(temp, 'manifest.json'), JSON.stringify(data), {
      flag: 'wx',
    });
    await rename(temp, this.path(folder));
    return digest(data);
  }
  async check(job: Job) {
    const root = this.path(job.folder!);
    const m: Manifest = JSON.parse(
      await readFile(join(root, 'manifest.json'), 'utf8'),
    );
    assert(
      m.release === job.release &&
        m.approval === job.approval &&
        digest(m) === job.artifact &&
        m.source.environment === 'local-noindex',
    );
    assert(sha(await readFile(join(root, 'input.json'))) === m.inputHash);
    const actual = await inventory(join(root, 'site'));
    assert.deepEqual(actual.files, m.files);
    assert.equal(actual.bytes, m.bytes);
    return m;
  }
}
