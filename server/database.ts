import { startupIndex } from './startupDatabase.js';
import type { createClientEnquiryPilot } from './clientEnquiryPilot.js';
import { quotationCollections } from './quotationService.js';
import { type Db } from 'mongodb';
import {
  estimationCollections,
  ensureEstimationIndexes,
} from './structuredEstimateRoutes.js';
import type { WorkspaceDocument } from './workspaceRecords.js';
import type { SavedPhoto } from './photoContract.js';

import { isValidEmail, normalizeEmail } from './password.js';

export type PhotoDocument = Omit<SavedPhoto, 'id'> & { _id: string };

export interface WorkspaceAccount {
  _id: string;
  emailNormalized: string;
  role: import('./permissions.js').WorkspaceRole;
  accessRoleId?: string;
  memberId?: string;
  previousMemberIds?: string[];
  // Empty string explicitly suppresses an inherited team portrait.
  profilePhoto?: string;
  profile?: {
    firstName: string;
    lastName?: string;
    mobile?: string;
    designation?: string;
    about?: string;
  };
  name?: string;
  status?: 'active' | 'suspended' | 'deactivated';
  inviteAdmins?: boolean;
  lastLogin?: Date;
  verifiedAt?: Date;
  teamAccess?: boolean;
  passwordHash: string;
  revision: number;
  createdAt: Date;
}

export interface WorkspaceSession {
  _id: string;
  email: string;
  accountRevision: number;
  role?: WorkspaceAccount['role'];
  expiresAt: Date;
  createdAt?: Date;
  replacedAt?: Date;
}

export interface WorkspaceAccessLink {
  _id: string;
  purpose: 'bootstrap' | 'reset';
  email: string;
  role?: WorkspaceAccount['role'];
  name?: string;
  invitedBy?: string;
  accountRevision?: number;
  accountCreatedAt?: Date;
  expiresAt: Date;
}

export interface WorkspaceAuditEvent {
  category?: 'business' | 'security';
  operationId?: string;
  documentNumber?: string;
  projectId?: string;
  outputId?: string;
  crew?: {
    estimateId: string;
    number?: string;
    version: number;
    positions: number;
  };
  actor?: string;
  action: string;
  target?: string;
  timestamp: Date;
  result: 'success' | 'failure';
}

export interface WorkspaceInvitation {
  _id: string;
  tokenHash: string;
  email: string;
  name: string;
  role: WorkspaceAccount['role'];
  accessRoleId?: string;
  memberId?: string;
  invitedBy: string;
  legacyBinding?: boolean;
  workspace?: 'studio';
  purpose?: 'invite';
  bootstrap?: boolean;
  attempts?: number;
  delivery?: 'sending' | 'failed' | 'sent';
  createdAt: Date;
  expiresAt: Date;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
}

export function studioCollections(db: Db) {
  return {
    ...estimationCollections(db),
    pilotWriter: undefined as
      | {
          epoch: number;
          command: ReturnType<
            typeof createClientEnquiryPilot
          >['authority']['command'];
          intake: ReturnType<
            typeof createClientEnquiryPilot
          >['authority']['intake'];
        }
      | undefined,
    pilotReaders: undefined as
      ReturnType<typeof createClientEnquiryPilot>['native'] | undefined,
    ...quotationCollections(db),
    photos: db.collection<PhotoDocument>('photoPlacements'),
    editingJobs:
      db.collection<import('./editing.js').EditingJob>('editingJobs'),
    teamLedger: db.collection<import('./teamPay.js').TeamEntry>('teamLedger'),
    workAssignments:
      db.collection<import('./assignments.js').Assignment>('workAssignments'),
    memberCatalogue:
      db.collection<import('./memberCatalogue.js').CatalogueRecord>(
        'memberCatalogue',
      ),
    teamMembers:
      db.collection<import('./teamMembers.js').Profile>('teamMembers'),
    workspaceData: db.collection<WorkspaceDocument>('workspaceData'),
    documentNumbers:
      db.collection<import('./documentNumbers.js').IssuedNumber>(
        'documentNumbers',
      ),
    backupPolicy: db.collection<{
      _id: string;
      minimum: number;
      days: number;
      protectLast: boolean;
      updatedAt: Date;
      updatedBy: string;
    }>('backupPolicy'),
    users: db.collection<WorkspaceAccount>('users'),
    accessRoles:
      db.collection<import('./iamRoles.js').AccessRole>('studioAccessRoles'),
    workspaceSessions: db.collection<WorkspaceSession>('workspaceSessions'),
    workspaceAccessLinks: db.collection<WorkspaceAccessLink>(
      'workspaceAccessLinks',
    ),
    workspaceAudit: db.collection<WorkspaceAuditEvent>('workspaceAudit'),
    workspaceInvitations: db.collection<WorkspaceInvitation>(
      'workspaceInvitations',
    ),
    workspaceAccessLocks: db.collection<{ _id: string; revision: number }>(
      'workspaceAccessLocks',
    ),
    limits: db.collection<{ _id: string; count: number; expiresAt: Date }>(
      'studioLoginLimits',
    ),
  };
}

export type StudioCollections = ReturnType<typeof studioCollections>;

export async function ensureStudioIndexes(collections: StudioCollections) {
  await ensureEstimationIndexes(collections);
  for (const collection of [
    collections.workspaceSessions,
    collections.workspaceAccessLinks,
    collections.limits,
  ]) {
    await startupIndex(collection, { expiresAt: 1 }, { expireAfterSeconds: 0 });
  }
  await startupIndex(
    collections.editingJobs,
    { bookingId: 1 },
    {
      unique: true,
      partialFilterExpression: { bookingId: { $type: 'string' } },
    },
  );
  await startupIndex(collections.editingJobs, { clientId: 1, created: -1 });
  await startupIndex(collections.editingJobs, { ref: 1 }, { unique: true });
  await startupIndex(
    collections.teamLedger,
    { claim: 1 },
    { unique: true, sparse: true },
  );
  await startupIndex(collections.teamLedger, { member: 1, seq: 1 });
  await startupIndex(collections.teamLedger, {
    member: 1,
    'op.type': 1,
    seq: -1,
  });
  await startupIndex(collections.teamLedger, { member: 1, 'op.source': 1 });
  await startupIndex(
    collections.accessRoles,
    { 'personal.liveId': 1 },
    { sparse: true },
  );
  await startupIndex(collections.workAssignments, {
    memberId: 1,
    status: 1,
    'scope.kind': 1,
  });
  await startupIndex(collections.teamLedger, { seq: 1 }, { unique: true });
  await startupIndex(
    collections.workAssignments,
    { crewPositionKey: 1 },
    {
      unique: true,
      partialFilterExpression: { crewPositionKey: { $type: 'string' } },
    },
  );
  await startupIndex(collections.workAssignments, {
    memberId: 1,
    status: 1,
    'intervals.report': 1,
  });
  await startupIndex(collections.workAssignments, {
    'scope.projectId': 1,
    status: 1,
  });
  await startupIndex(collections.workAssignments, {
    'intervals.report': 1,
    _id: 1,
  });
  await startupIndex(collections.workspaceSessions, { email: 1 });
  await startupIndex(collections.workspaceAudit, { timestamp: -1, _id: -1 });
  await startupIndex(
    collections.workspaceInvitations,
    { tokenHash: 1 },
    { unique: true },
  );
  await startupIndex(collections.workspaceInvitations, { email: 1, status: 1 });
  await startupIndex(
    collections.users,
    { emailNormalized: 1 },
    { unique: true },
  );
  await startupIndex(
    collections.users,
    { accessRoleId: 1 },
    { partialFilterExpression: { role: 'custom' } },
  );
  await startupIndex(
    collections.users,
    { memberId: 1 },
    { unique: true, sparse: true },
  );
  await startupIndex(collections.photos, { publicId: 1 }, { sparse: true });
}

export async function migrateStudioUsers(
  db: Db,
  collections: StudioCollections,
) {
  const {
    users,
    workspaceAccessLocks: locks,
    workspaceAccessLinks: links,
  } = collections;
  const migration = 'canonical-users-v1';
  // Initialize locks outside transactions so concurrent first writes contend on
  // existing documents. The migration marker commits with the copied accounts.
  for (const id of [migration, 'owner-bootstrap']) {
    await locks.updateOne(
      { _id: id },
      { $setOnInsert: { revision: 0 } },
      { upsert: true },
    );
  }

  return db.client.withSession((session) =>
    session.withTransaction(
      async () => {
        const pending = await locks.updateOne(
          { _id: migration, revision: 0 },
          { $set: { revision: 1 } },
          { session },
        );
        if (!pending.modifiedCount) return 0;
        const legacy =
          db.collection<Omit<WorkspaceAccount, 'emailNormalized'>>(
            'workspaceAccounts',
          );
        let migrated = 0;
        for await (const account of legacy.find({}, { session })) {
          const emailNormalized = normalizeEmail(account._id);
          if (!isValidEmail(emailNormalized)) {
            throw new Error(
              'Cannot migrate a Studio account with an invalid email.',
            );
          }
          const result = await users.updateOne(
            { _id: account._id, emailNormalized },
            { $setOnInsert: { ...account, emailNormalized } },
            { upsert: true, session },
          );
          migrated += result.upsertedCount;
        }
        // Retire pre-bootstrap links while leaving recovery and invitations intact.
        await db
          .collection('workspaceAccessLinks')
          .deleteMany({ purpose: 'setup' }, { session });
        if (await users.findOne({}, { projection: { _id: 1 }, session })) {
          await links.deleteMany({ purpose: 'bootstrap' }, { session });
        }
        return migrated;
      },
      { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
    ),
  );
}

export function publicPhoto({ _id, ...photo }: PhotoDocument): SavedPhoto {
  const { src, publicId, width, height, alt, crop, revision, variants } = photo;
  return {
    id: _id,
    src,
    publicId,
    width,
    height,
    alt,
    crop,
    revision,
    variants: variants?.map(({ width, src }) => ({ width, src })),
  };
}

// Only pending, unexpired invitations from an existing owner are eligible.
// Reversal never reopens an accepted, revoked or expired invitation.
export async function migrateInvitationBindings(
  c: StudioCollections,
  direction: 'up' | 'down' = 'up',
) {
  if (direction === 'down')
    return c.workspaceInvitations.updateMany(
      { legacyBinding: true, status: 'pending' },
      { $unset: { legacyBinding: '', workspace: '', purpose: '' } },
    );
  const owners = await c.users.distinct('_id', {
    role: 'owner',
    status: { $nin: ['suspended', 'deactivated'] },
  });
  return c.workspaceInvitations.updateMany(
    {
      status: 'pending',
      invitedBy: { $in: owners },
      expiresAt: { $gt: new Date() },
      role: { $in: ['manager', 'editor', 'portfolio-editor'] },
      workspace: { $exists: false },
      purpose: { $exists: false },
    },
    { $set: { workspace: 'studio', purpose: 'invite', legacyBinding: true } },
  );
}
