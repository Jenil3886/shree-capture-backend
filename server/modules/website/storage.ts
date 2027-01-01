import type { Composition } from '../editorial-media/model.js';
import type { Db } from 'mongodb';
import { startupIndex } from '../../database/startupDatabase.js';
import type { DraftBody, Kind } from './content.js';

export interface ContentHead {
  _id: string;
  kind: Kind;
  slug: string;
  name: string;
  revision: number;
  status: 'draft' | 'unpublished' | 'archived';
  createdAt: Date;
  updatedAt: Date;
}
export interface ContentRevision {
  contentId: string;
  revision: number;
  body: DraftBody;
  author: string;
  createdAt: Date;
  restoredFrom?: number;
  editorialMediaIds?: string[];
}
export interface ReleaseEntry {
  releaseId: string;
  contentId: string;
  revision: number;
  kind: Kind;
  slug: string;
  path: string | null;
  body: DraftBody;
  assets: PublicAsset[];
  editorialMediaIds?: string[];
}
export interface PublicAsset {
  source: 'placement' | 'branding' | 'editorial';
  composition?: Composition;
  variants?: {
    format: string;
    width: number;
    height: number;
    bytes: number;
    checksum: string;
    url: string;
  }[];
  id: string;
  url: string;
}
export interface Release {
  history?: { from: string; contentId: string; to: string | null }[];
  _id: string;
  previous: string | null;
  epoch: number;
  checksum: string;
  status: 'prepared' | 'failed' | 'activated-local';
  createdAt: Date;
  createdBy: string;
  activatedAt?: Date;
  rollbackOf?: string;
  failure?: 'verification-mismatch' | 'outdated-release';
  routeCount: number;
  contentCount: number;
}
export interface SiteState {
  _id: 'website';
  epoch: number;
  active: string | null;
}
export interface MutationReceipt {
  _id: string;
  actor: string;
  signature: string;
  result: object;
  createdAt: Date;
}
export const websiteCollections = (db: Db) => ({
  brands: db.collection<{
    _id: string;
    filename: string;
    public?: boolean;
    lifecycle: string;
  }>('brandingAssets'),
  heads: db.collection<ContentHead>('websiteContent'),
  revisions: db.collection<ContentRevision>('websiteRevisions'),
  releases: db.collection<Release>('websiteReleases'),
  entries: db.collection<ReleaseEntry>('websiteReleaseEntries'),
  state: db.collection<SiteState>('websiteState'),
  receipts: db.collection<MutationReceipt>('websiteReceipts'),
});
export type WebsiteCollections = ReturnType<typeof websiteCollections>;

export async function ensureWebsiteIndexes(db: Db) {
  const c = websiteCollections(db);
  await startupIndex(c.revisions, { editorialMediaIds: 1 }, { sparse: true });
  await startupIndex(c.entries, { editorialMediaIds: 1 }, { sparse: true });
  await startupIndex(c.heads, { kind: 1, slug: 1 }, { unique: true });
  await startupIndex(c.heads, { kind: 1, _id: 1 });
  await startupIndex(c.heads, { updatedAt: -1, _id: -1 });
  await startupIndex(c.releases, { createdAt: -1, _id: -1 });
  await startupIndex(
    c.revisions,
    { contentId: 1, revision: -1 },
    { unique: true },
  );
  await startupIndex(
    c.entries,
    { releaseId: 1, contentId: 1 },
    { unique: true },
  );
  await startupIndex(c.entries, { releaseId: 1, kind: 1, contentId: 1 });
  await startupIndex(
    c.entries,
    { releaseId: 1, path: 1 },
    {
      unique: true,
      partialFilterExpression: { path: { $type: 'string' } },
    },
  );
}
