import { createHash } from 'node:crypto';
import type { Db } from 'mongodb';
import { z } from 'zod';
import { studioCollections } from '../../database/database.js';
import { eligibleSlug, mediaOf, pathFor, recordInput } from './content.js';
import { resolveMedia } from './media.js';
import { ensureWebsiteIndexes } from './storage.js';
import { websiteRepository } from './repository.js';

const bundleSchema = z.strictObject({
  version: z.literal(1),
  records: z.array(recordInput).min(1).max(100),
  evidence: z
    .array(
      z.strictObject({
        path: z.string().max(120),
        canonical: z.url(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .max(100),
});
export type ImportBundle = z.infer<typeof bundleSchema>;

export function readImport(value: unknown) {
  const input = bundleSchema.parse(value);
  const keys = input.records.map(({ kind, slug }) => kind + ':' + slug);
  if (
    new Set(keys).size !== keys.length ||
    input.records.some(({ kind, slug }) => !eligibleSlug(kind, slug))
  )
    throw Error(
      'The inventory contains duplicate or reserved content identifiers.',
    );
  for (const { path, canonical } of input.evidence) {
    const url = new URL(canonical);
    if (
      url.protocol !== 'https:' ||
      url.pathname !== path ||
      !input.records.some(({ kind, slug }) => pathFor(kind, slug) === path)
    )
      throw Error(
        'A canonical route does not match the extracted content inventory.',
      );
  }
  return input;
}
function requestKey(key: string) {
  const hash = createHash('sha256')
    .update('website-cms-import-v1:' + key)
    .digest('hex')
    .slice(0, 32)
    .split('');
  hash[12] = '4';
  hash[16] = '8';
  const value = hash.join('');
  return [
    value.slice(0, 8),
    value.slice(8, 12),
    value.slice(12, 16),
    value.slice(16, 20),
    value.slice(20),
  ].join('-');
}

export function importInventory(input: ImportBundle) {
  return {
    routeCount: input.evidence.length,
    records: input.records.map(({ kind, slug, body }) => ({
      kind,
      slug,
      route: pathFor(kind, slug),
      sections: body.sections.length,
      references: mediaOf(body).length,
      seo: Boolean(body.seo),
    })),
  };
}

export async function importSyntheticWebsite(db: Db, input: ImportBundle) {
  const uri = process.env.CMS_IMPORT_MONGODB_URI ?? '';
  if (
    process.env.NODE_ENV !== 'test' ||
    process.env.SHREE_CMS_SYNTHETIC !== 'yes' ||
    !/^mongodb:\/\/127\.0\.0\.1:(?!27017\/)\d{4,5}\/\?directConnection=true$/.test(
      uri,
    ) ||
    !/^cms3a_import_[a-z0-9_]{6,36}$/.test(db.databaseName)
  )
    throw Error(
      'Import requires a dedicated isolated test replica set and namespace.',
    );
  const hello = await db.command({ hello: 1 });
  if (
    hello.setName !== 'cms3a' ||
    !hello.isWritablePrimary ||
    !Array.isArray(hello.hosts) ||
    hello.hosts.length !== 1 ||
    hello.hosts[0] !== new URL(uri).host
  )
    throw Error('Import requires the isolated cms3a loopback primary.');
  await ensureWebsiteIndexes(db);
  const refs = input.records.flatMap(({ body }) => mediaOf(body));
  const resolved = await db.client.withSession((session) =>
    resolveMedia(db, refs, session),
  );
  if (!resolved.assets)
    throw Error('Unresolved media: ' + JSON.stringify(resolved.unavailable));
  const repo = websiteRepository(db, studioCollections(db));
  const results = [];
  for (const record of input.records) {
    const { kind, slug } = record;
    const requestId = requestKey(kind + ':' + slug);
    let existing = await repo.heads.findOne(
      { kind, slug },
      { projection: { _id: 1, revision: 1 } },
    );
    if (!existing) {
      try {
        await repo.mutate(
          requestId,
          { action: 'create', ...record },
          async () => ({ role: 'owner', email: 'cms-import@fixture.invalid' }),
        );
      } catch (error) {
        if (!(
          error instanceof Error &&
          'code' in error &&
          error.code === 'DUPLICATE_SLUG'
        ))
          throw error;
        existing = await repo.heads.findOne(
          { kind, slug },
          { projection: { _id: 1, revision: 1 } },
        );
        if (!existing) throw error;
      }
    }
    results.push({ kind, slug, result: existing ? 'preserved' : 'created' });
  }
  return results;
}
