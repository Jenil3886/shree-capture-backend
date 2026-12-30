import { startupIndex } from '../startupDatabase.js';
import { ensureEstimationIndexes } from '../../modules/estimates/structuredEstimateRoutes.js';
import { type StudioCollections } from '../database.js';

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
