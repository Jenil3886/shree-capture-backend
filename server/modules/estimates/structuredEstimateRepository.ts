import { startupIndex } from '../../database/startupDatabase.js';
import { type CapabilityApproval } from '../packages/catalogueCapability.js';
import { type PackageSource } from '../packages/samplePackageModel.js';
import { type Db } from 'mongodb';
import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';
import type { Client } from '../workspace/workspaceModel.js';
import { costsSchema,validateScope,type Catalog,type Estimate } from './structuredEstimate.js';
import { checkpoint } from './structuredEstimateValidation.js';
export const structuredEnabled = () =>
  process.env.STUDIO_STRUCTURED_ESTIMATES === 'true';

export type Author = {
  role: 'owner' | 'manager' | 'custom';
  email: string;
  accountId: string;
};

export type StructuredVersion = {
  _id: string;
  quoteId: string;
  version: number;
  number: string;
  schemaVersion: 1;
  basedOn?: number;
  sourcePackage?: PackageSource;
  savedAt: Date;
  savedBy: string;
  client: Client;
  estimate: Estimate;
  totals: ReturnType<typeof validateScope>;
};

type CatalogRevision = {
  _id: string;
  id: string;
  revision: number;
  head: boolean;
  value: Catalog;
  serviceKey?: string;
  capability?: CapabilityApproval;
  timelineApproval?: CapabilityApproval;
  privacyApproval?: CapabilityApproval & { reference: string };
};

export type Receipt = {
  _id: string;
  actor: string;
  digest: string;
  result: { id: string; version: number };
};

export function estimationCollections(db: Db) {
  return {
    estimateVersions: db.collection<StructuredVersion>('estimateVersions'),
    estimateDrafts: db.collection<DraftRecord>('estimateDrafts'),
    estimateCatalog: db.collection<CatalogRevision>('estimateCatalog'),
    estimateWriteReceipts: db.collection<Receipt>('estimateWriteReceipts'),
    estimateCostPlans: db.collection<{
      _id: string;
      revision: number;
      rows?: z.infer<typeof costsSchema>;
      reference?: string;
    }>('estimateCostPlans'),
  };
}

export function serviceKey(value: Pick<Catalog, 'name' | 'category'>) {
  return JSON.stringify(
    [value.category || 'Other services', value.name].map((text) =>
      text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase(),
    ),
  );
}

export async function ensureEstimationIndexes(c: StudioCollections) {
  await startupIndex(
    c.estimateCatalog,
    { serviceKey: 1 },
    {
      unique: true,
      partialFilterExpression: { head: true, serviceKey: { $type: 'string' } },
    },
  );

  if (!structuredEnabled()) return;
  await startupIndex(
    c.estimateVersions,
    { quoteId: 1, version: -1 },
    { unique: true },
  );
  await startupIndex(
    c.estimateCatalog,
    { id: 1, revision: 1 },
    { unique: true },
  );
  await startupIndex(
    c.estimateCatalog,
    { id: 1, head: 1 },
    { unique: true, partialFilterExpression: { head: true } },
  );
}

export type DraftRecord = {
  _id: string;
  revision: string;
  snapshot: z.infer<typeof checkpoint> | null;
  completed?: { id: string; version: number };
  updatedAt: Date;
};
