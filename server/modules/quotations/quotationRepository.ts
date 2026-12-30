import { startupIndex } from '../../database/startupDatabase.js';
import { commercialReview } from '../workspace/commercialReview.js';
import { type Db } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import { type IssuedContent, type QuoteConfiguration } from './quotationContent.js';

type State =
  | 'open'
  | 'revision-requested'
  | 'declined'
  | 'accepted'
  | 'revoked'
  | 'superseded';

export type Issue = {
  _id: string;
  quoteId: string;
  version: number;
  content: IssuedContent;
  checksum: string;
  state: State;
  issuedBy: string;
  configurationRevision?: number;
  sourceHash?: string;
  review?: { reason: string; checks: ReturnType<typeof commercialReview> };
  viewedAt?: Date;
  sentAt?: Date;
};

type Control = {
  _id: string;
  revision: number;
  active?: string;
  accepted?: string;
};

export type Artifact = {
  _id: string;
  state: 'pending' | 'processing' | 'failed' | 'ready' | 'damaged';
  key: string;
  attempts: number;
  lease?: string;
  leaseUntil?: Date;
  objectVersion?: string;
  expectedChecksum?: string;
  checksum?: string;
  byteCount?: number;
  createdAt?: Date;
  mime?: 'application/pdf';
  rendererVersion: string;
  templateVersion: string;
};

type Grant = {
  _id: string;
  issue: string;
  quoteId: string;
  version: number;
  scope: 'read' | 'decision';
  createdAt: Date;
  expiresAt: Date;
  revokedAt?: Date;
};

export type Evidence = {
  _id: string;
  issue: string;
  version: number;
  checksum: string;
  pdfChecksum: string;
  identity: string;
  method: string;
  acceptedAt: Date;
  recordedAt: Date;
  terms: string;
  reference: string;
  actor: string;
  operationId: string;
  reason?: string;
};

type Activity = {
  issue: string;
  quoteId: string;
  type: string;
  timestamp: Date;
  actor: string;
  message?: string;
  operationId?: string;
};

export function quotationCollections(db: Db) {
  return {
    quoteConfiguration: db.collection<{
      _id: 'studio';
      revision: number;
      value: QuoteConfiguration;
    }>('quoteConfiguration'),
    quotePolicyVersions: db.collection<{
      _id: string;
      revision: number;
      value: QuoteConfiguration;
      savedAt: Date;
      savedBy: string;
    }>('quotePolicyVersions'),
    quoteControls: db.collection<Control>('quoteControls'),
    quoteIssues: db.collection<Issue>('quoteIssues'),
    quoteArtifacts: db.collection<Artifact>('quoteArtifacts'),
    quoteGrants: db.collection<Grant>('quoteGrants'),
    quoteVerification: db.collection<{
      _id: string;
      issue: string;
      address: string;
      name: string;
      salt: string;
      method?: string;
      grant?: string;
      digest?: string;
      expiresAt?: Date;
      resendAfter?: Date;
      latest?: string;
      attempts?: number;
      usedAt?: Date;
    }>('quoteVerification'),
    quoteEvidence: db.collection<Evidence>('quoteEvidence'),
    quoteActivity: db.collection<Activity>('quoteActivity'),
  };
}

export async function ensureQuotationIndexes(c: StudioCollections) {
  await startupIndex(
    c.quoteIssues,
    { quoteId: 1, version: -1 },
    { unique: true },
  );
  await startupIndex(c.quoteArtifacts, { state: 1, leaseUntil: 1 });
  await startupIndex(c.quoteGrants, { issue: 1, scope: 1, revokedAt: 1 });
  await startupIndex(
    c.quoteVerification,
    { expiresAt: 1 },
    { expireAfterSeconds: 0 },
  );
  await startupIndex(c.quoteActivity, { quoteId: 1, timestamp: -1 });
}
