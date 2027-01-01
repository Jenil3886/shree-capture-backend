import type { createClientEnquiryPilot } from '../modules/clients/clientEnquiryPilot.js';
import { quotationCollections } from '../modules/quotations/quotationService.js';
import { type Db } from 'mongodb';
import { estimationCollections } from '../modules/estimates/structuredEstimateRoutes.js';
import type { WorkspaceDocument } from '../modules/workspace/workspaceRecords.js';
import type { SavedPhoto } from '../modules/media/photoContract.js';

export type PhotoDocument = Omit<SavedPhoto, 'id'> & { _id: string };

export interface WorkspaceAccount {
  _id: string;
  emailNormalized: string;
  role: import('../modules/iam/permissions.js').WorkspaceRole;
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
  changedFields?: readonly string[];
  previousRevision?: number;
  revision?: number;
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
      db.collection<import('../modules/editing/editing.js').EditingJob>(
        'editingJobs',
      ),
    teamLedger:
      db.collection<import('../modules/team-payments/teamPay.js').TeamEntry>(
        'teamLedger',
      ),
    workAssignments:
      db.collection<import('../modules/assignments/assignments.js').Assignment>(
        'workAssignments',
      ),
    memberCatalogue:
      db.collection<
        import('../modules/team-members/memberCatalogue.js').CatalogueRecord
      >('memberCatalogue'),
    teamMembers:
      db.collection<import('../modules/team-members/teamMembers.js').Profile>(
        'teamMembers',
      ),
    workspaceData: db.collection<WorkspaceDocument>('workspaceData'),
    documentNumbers:
      db.collection<
        import('../modules/documents/documentNumbers.js').IssuedNumber
      >('documentNumbers'),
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
      db.collection<import('../modules/iam/iamRoles.js').AccessRole>(
        'studioAccessRoles',
      ),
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

export { ensureStudioIndexes } from './indexes/studioIndexes.js';

export {
  migrateStudioUsers,
  migrateInvitationBindings,
} from './initialization/accountInitialization.js';

export { publicPhoto } from '../modules/media/publicPhoto.js';
