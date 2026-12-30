import { type Db } from 'mongodb';
import { isValidEmail, normalizeEmail } from '../../modules/auth/password.js';
import { type StudioCollections, type WorkspaceAccount } from '../database.js';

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
