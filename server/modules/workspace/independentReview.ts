import { lockAccess } from '../iam/iamRoles.js';
import type { ClientSession } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import { WorkspaceError } from './workspaceCommands.js';

// Email matches are evidence of a conflict only. Never use them to authorize access.
export async function reviewConflicts(
  c: StudioCollections,
  session: ClientSession,
  actor: string,
  revision: number,
) {
  await lockAccess(c, session);
  const user = await c.users.findOne(
    { _id: actor, revision, status: { $nin: ['deactivated', 'suspended'] } },
    {
      session,
      projection: { memberId: 1, previousMemberIds: 1, emailNormalized: 1 },
    },
  );
  if (!user) throw new WorkspaceError(403, 'Please sign in again.');
  const ids = new Set(user.previousMemberIds ?? []);
  if (user.memberId) ids.add(user.memberId);
  if (user.emailNormalized) {
    const profiles = await c.teamMembers
      .find(
        { email: user.emailNormalized },
        {
          session,
          projection: { _id: 1 },
          collation: { locale: 'en', strength: 2 },
        },
      )
      .toArray();
    for (const profile of profiles) ids.add(profile._id);
  }
  return ids;
}
