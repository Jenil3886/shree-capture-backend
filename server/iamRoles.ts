import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { ClientSession, MongoClient } from 'mongodb';
import { z } from 'zod';
import type { StudioCollections, WorkspaceAccount } from './database.js';
import {
  authorize,
  permissionInventory,
  permissionSchema,
} from './iamRecords.js';
import { rolePermissions } from './permissions.js';
import { WorkspaceError } from './workspaceCommands.js';

export const activeRoleFilter = { kind: 'role', archived: false } as const;

const definition = z.strictObject({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300),
  kind: z.enum(['role', 'preset']),
  grants: permissionSchema,
});
type Definition = z.infer<typeof definition>;
export type AccessRole = Definition & {
  _id: string;
  revision: number;
  archived: boolean;
};

export function lockAccess(c: StudioCollections, session: ClientSession) {
  return c.workspaceAccessLocks.updateOne(
    { _id: 'owner-bootstrap' },
    { $inc: { revision: 1 } },
    { session, upsert: true },
  );
}

export function iamRoleRoutes(
  c: StudioCollections,
  client: MongoClient,
  verify: (email: string, password: unknown) => Promise<unknown>,
  recheck: (id: string) => void,
) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (res.locals.workspaceActor?.role !== 'owner')
      throw new WorkspaceError(
        403,
        'Only the Studio Owner can manage access roles.',
      );
    next();
  });
  router.get('/', async (_req, res) => {
    const [roles, counts] = await Promise.all([
      c.accessRoles.find({}).sort({ name: 1, _id: 1 }).toArray(),
      c.users
        .aggregate<{ _id: string; count: number }>([
          { $match: { role: 'custom', accessRoleId: { $exists: true } } },
          { $group: { _id: '$accessRoleId', count: { $sum: 1 } } },
        ])
        .toArray(),
    ]);
    const countByRole = new Map(counts.map(({ _id, count }) => [_id, count]));
    res.json({
      roles: roles.map((role) => ({
        ...role,
        assigned: countByRole.get(role._id) ?? 0,
      })),
      builtIns: Object.entries(rolePermissions)
        .filter(([id]) => id !== 'custom')
        .map(([id, permissions]) => ({ id, permissions })),
      inventory: permissionInventory,
    });
  });

  async function change<T>(
    locals: { workspaceActor?: { email: string }; accountRevision?: number },
    currentPassword: string,
    operation: (session: ClientSession, email: string) => Promise<T>,
  ) {
    const email = locals.workspaceActor!.email;
    await verify(email, currentPassword);
    return client.withSession((session) =>
      session.withTransaction(async () => {
        await lockAccess(c, session);
        const owner = await c.users.findOne(
          {
            _id: email,
            role: 'owner',
            revision: locals.accountRevision,
            status: { $nin: ['suspended', 'deactivated'] },
          },
          { session },
        );
        if (!owner) throw new WorkspaceError(403, 'Owner access changed.');
        return operation(session, email);
      }),
    );
  }

  function audit(
    session: ClientSession,
    actor: string,
    target: string,
    action: string,
  ) {
    return c.workspaceAudit.insertOne(
      {
        actor,
        target,
        action,
        timestamp: new Date(),
        result: 'success',
      },
      { session },
    );
  }

  async function expireAccounts(ids: string[], session: ClientSession) {
    if (!ids.length) return;
    await c.users.updateMany(
      { _id: { $in: ids } },
      { $inc: { revision: 1 } },
      { session },
    );
    await c.workspaceSessions.deleteMany({ email: { $in: ids } }, { session });
  }

  const password = z.string().min(1).max(256);
  const revision = z.int().positive();
  const save = definition.extend({
    currentPassword: password,
    revision: revision.optional(),
  });
  router.put('/:id', async (req, res) => {
    const input = save.safeParse(req.body);
    if (!input.success)
      throw new WorkspaceError(
        422,
        'Check the role or preset, including its permission scopes.',
      );
    const { currentPassword, revision, ...fields } = input.data;
    const create = req.params.id === 'new';
    if (create === (revision !== undefined))
      throw new WorkspaceError(422, 'Reload the role and try again.');
    const id = create ? randomUUID() : req.params.id;
    const ids = await change(
      res.locals,
      currentPassword,
      async (session, email) => {
        if (create) {
          await c.accessRoles.insertOne(
            { _id: id, ...fields, revision: 1, archived: false },
            { session },
          );
        } else {
          const saved = await c.accessRoles.updateOne(
            { _id: id, revision, kind: fields.kind, archived: false },
            { $set: fields, $inc: { revision: 1 } },
            { session },
          );
          if (!saved.matchedCount)
            throw new WorkspaceError(
              409,
              'This definition changed or is protected.',
            );
        }
        const ids =
          fields.kind === 'role'
            ? await c.users.distinct(
                '_id',
                { role: 'custom', accessRoleId: id },
                { session },
              )
            : [];
        await expireAccounts(ids, session);
        if (!create && fields.kind === 'role')
          await c.workspaceInvitations.updateMany(
            { role: 'custom', accessRoleId: id, status: 'pending' },
            { $set: { status: 'revoked' } },
            { session },
          );
        await audit(
          session,
          email,
          id,
          create ? 'iam.definition.create' : 'iam.definition.update',
        );
        return ids;
      },
    );
    ids.forEach(recheck);
    res.status(create ? 201 : 200).json({ id });
  });

  router.post('/:id/archive', async (req, res) => {
    const input = z
      .strictObject({ currentPassword: password, revision })
      .safeParse(req.body);
    if (!input.success)
      throw new WorkspaceError(422, 'Reload the definition and try again.');
    await change(
      res.locals,
      input.data.currentPassword,
      async (session, email) => {
        const id = req.params.id;
        if (
          await c.users.findOne(
            { role: 'custom', accessRoleId: id },
            { session },
          )
        )
          throw new WorkspaceError(
            409,
            'Reassign the accounts using this role first.',
          );
        const updated = await c.accessRoles.updateOne(
          { _id: id, revision: input.data.revision, archived: false },
          { $set: { archived: true }, $inc: { revision: 1 } },
          { session },
        );
        if (!updated.matchedCount)
          throw new WorkspaceError(
            409,
            'This definition changed or is protected.',
          );
        await c.workspaceInvitations.updateMany(
          { role: 'custom', accessRoleId: id, status: 'pending' },
          { $set: { status: 'revoked' } },
          { session },
        );
        await audit(session, email, id, 'iam.definition.archive');
      },
    );
    res.sendStatus(204);
  });

  router.post('/assign/:email', async (req, res) => {
    const input = z
      .strictObject({
        roleId: z.string().uuid().nullable(),
        currentPassword: password,
      })
      .safeParse(req.body);
    if (!input.success)
      throw new WorkspaceError(
        422,
        'Choose a custom role or restore assigned-work access.',
      );
    const targetId = await change(
      res.locals,
      input.data.currentPassword,
      async (session, actor) => {
        const target = await c.users.findOne(
          { emailNormalized: req.params.email },
          { session },
        );
        if (!target || target.role === 'owner' || !target.memberId)
          throw new WorkspaceError(
            409,
            'Choose a linked team account with a non-Owner role.',
          );
        const roleId = input.data.roleId;
        if (
          roleId &&
          !(await c.accessRoles.findOne(
            { _id: roleId, ...activeRoleFilter },
            { session },
          ))
        )
          throw new WorkspaceError(409, 'This role is unavailable.');
        if (!roleId && target.role !== 'custom')
          throw new WorkspaceError(
            409,
            'This account does not use a custom role.',
          );
        await c.users.updateOne(
          { _id: target._id },
          roleId
            ? {
                $set: {
                  role: 'custom',
                  accessRoleId: roleId,
                  inviteAdmins: false,
                  teamAccess: false,
                },
              }
            : {
                $set: {
                  role: 'editor',
                  inviteAdmins: false,
                  teamAccess: true,
                },
                $unset: { accessRoleId: '' },
              },
          { session },
        );
        await expireAccounts([target._id], session);
        await audit(session, actor, target.emailNormalized, 'iam.role.assign');
        return target._id;
      },
    );
    recheck(targetId);
    res.sendStatus(204);
  });

  return router;
}

export async function resolveCustomRole(
  c: StudioCollections,
  account: Pick<WorkspaceAccount, 'memberId' | 'accessRoleId'>,
  session?: ClientSession,
) {
  if (!account.memberId || !account.accessRoleId) return undefined;
  const definition = await c.accessRoles.findOne(
    { _id: account.accessRoleId, ...activeRoleFilter },
    { session },
  );
  const grants = authorize(definition?.grants);
  if (!definition || !grants) return undefined;
  const member = await c.teamMembers.findOne(
    { _id: account.memberId, active: true },
    { session, projection: { _id: 1 } },
  );
  if (!member) return undefined;
  return {
    role: 'custom' as const,
    memberId: member._id,
    access: { grants },
  };
}

// Read grants inside the business transaction and serialize with access changes.
export async function verifyCustomWrite(
  c: StudioCollections,
  session: ClientSession,
  locals: {
    currentSessionId: string;
    accountRevision: number;
    workspaceActor: { email: string; memberId: string };
  },
) {
  await lockAccess(c, session);
  const { email, memberId } = locals.workspaceActor;
  const current = await c.workspaceSessions.findOne(
    {
      _id: locals.currentSessionId,
      email,
      accountRevision: locals.accountRevision,
      replacedAt: { $exists: false },
      expiresAt: { $gt: new Date() },
    },
    { session },
  );
  const account =
    current &&
    (await c.users.findOne(
      {
        _id: email,
        revision: current.accountRevision,
        role: 'custom',
        status: { $nin: ['suspended', 'deactivated'] },
      },
      { session },
    ));
  const actor = account && (await resolveCustomRole(c, account, session));
  if (!actor || actor.memberId !== memberId)
    throw new WorkspaceError(403, 'Your access changed.');
  return { ...actor, email };
}
