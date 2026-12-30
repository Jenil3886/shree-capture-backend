import { roleImpact } from './roleImpact.js';
import { personalSelection, decisionsFor, resolvePersonal, type PersonalAccess } from '../auth/personalAccess.js';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { ClientSession, MongoClient } from 'mongodb';
import { z } from 'zod';
import type { StudioCollections, WorkspaceAccount } from '../../database/database.js';
import { authorize, permissionInventory, permissionSchema } from './iamRecords.js';
import { isTemplateRole, roleTemplates, templateRole } from './iamTemplates.js';
import { rolePermissions } from './permissions.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';

export const activeRoleFilter = { kind: 'role', archived: false } as const;

export const invitationRoleDraft = z.strictObject({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300),
  grants: permissionSchema,
});

const definition = invitationRoleDraft.extend({
  kind: z.enum(['role', 'preset']),
});

type Definition = z.infer<typeof definition>;

export type AccessRole = Definition & {
  personal?: PersonalAccess;
  _id: string;
  revision: number;
  archived: boolean;
};

export const invitationRoleSelection = z.strictObject({
  role: z.enum(['manager', 'editor', 'portfolio-editor', 'custom']),
  accessRoleId: z.string().uuid().optional(),
  accessRoleRevision: z.int().positive().optional(),
  personal: personalSelection.optional(),
  templateId: z.string().max(64).optional(),
  roleDraft: invitationRoleDraft.optional(),
});

export type RoleSelection = z.infer<typeof invitationRoleSelection>;

export function validRoleSelection(input: RoleSelection) {
  const count =
    Number(!!input.accessRoleId) +
    Number(!!input.templateId) +
    Number(!!input.roleDraft) +
    Number(!!input.personal);
  return (
    count === Number(input.role === 'custom') &&
    (!input.accessRoleRevision || !!input.accessRoleId)
  );
}

export async function selectedAccessRole(
  c: StudioCollections,
  session: ClientSession,
  selection: Pick<
    RoleSelection,
    | 'accessRoleId'
    | 'accessRoleRevision'
    | 'templateId'
    | 'roleDraft'
    | 'personal'
  >,
  actor: string,
  resend = false,
) {
  let personal: PersonalAccess | undefined;
  if (selection.personal) {
    const { baseId, revision } = selection.personal;
    const base =
      baseId && revision
        ? await c.accessRoles.findOne(
            { _id: baseId, revision, ...activeRoleFilter },
            { session },
          )
        : undefined;
    if ((baseId || revision) && !base)
      throw new WorkspaceError(
        409,
        'Base role changed. Reload and review access.',
      );
    personal = {
      ...selection.personal,
      ...(base && {
        base: base.personal
          ? base.personal.base
          : { name: base.name, grants: base.grants },
      }),
    };
    const liveId = base?.personal ? base.personal.liveId : base?._id;
    if (liveId) {
      personal.liveId = liveId;
      personal.decisions = decisionsFor(personal, base?.personal);
    }
    selection = {
      roleDraft: {
        ...resolvePersonal(personal),
        description: 'Individual access',
      },
    };
  }
  if (selection.templateId) {
    const role = templateRole(selection.templateId);
    if (!role)
      throw new WorkspaceError(422, 'Choose an assignable role template.');
    const { _id, ...fields } = role;
    await c.accessRoles.updateOne(
      { _id },
      { $setOnInsert: fields },
      { session, upsert: true },
    );
    return _id;
  }
  if (selection.roleDraft) {
    const _id = randomUUID();
    await c.accessRoles.insertOne(
      {
        ...selection.roleDraft,
        ...(personal && { personal }),
        _id,
        kind: 'role',
        revision: 1,
        archived: false,
      },
      { session },
    );
    await c.workspaceAudit.insertOne(
      {
        actor,
        target: _id,
        action: 'iam.definition.create',
        timestamp: new Date(),
        result: 'success',
      },
      { session },
    );
    return _id;
  }
  const role =
    selection.accessRoleId &&
    (await c.accessRoles.findOne(
      {
        _id: selection.accessRoleId,
        ...activeRoleFilter,
        ...(selection.accessRoleRevision && {
          revision: selection.accessRoleRevision,
        }),
      },
      { session },
    ));
  if (!role || (role.personal && !resend) || !authorize(role.grants))
    throw new WorkspaceError(
      409,
      'Access role changed or is unavailable. Reload and review access.',
    );
  return role._id;
}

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
    const [roles, counts, invitations] = await Promise.all([
      c.accessRoles.find({}).sort({ name: 1, _id: 1 }).toArray(),
      c.users
        .aggregate<{ _id: string; count: number }>([
          { $match: { role: 'custom', accessRoleId: { $exists: true } } },
          { $group: { _id: '$accessRoleId', count: { $sum: 1 } } },
        ])
        .toArray(),
      c.workspaceInvitations.distinct('accessRoleId', {
        status: { $in: ['pending', 'expired'] },
        role: 'custom',
      }),
    ]);
    const countByRole = new Map(counts.map(({ _id, count }) => [_id, count]));
    for (const role of roles) {
      if (role.personal?.liveId)
        countByRole.set(
          role.personal.liveId,
          (countByRole.get(role.personal.liveId) ?? 0) +
            (countByRole.get(role._id) ?? 0),
        );
    }
    res.json({
      roles: roles
        .filter(
          (r) =>
            !r.personal ||
            countByRole.has(r._id) ||
            invitations.includes(r._id),
        )
        .map((role) => ({
          ...role,
          protected: !!role.personal || isTemplateRole(role._id),
          assigned: countByRole.get(role._id) ?? 0,
        })),
      builtIns: Object.entries(rolePermissions)
        .filter(([id]) => id !== 'custom')
        .map(([id, permissions]) => ({ id, permissions })),
      inventory: permissionInventory,
      templates: roleTemplates,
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
  router.post('/:id/impact', async (req, res) => {
    const input = definition.extend({ revision }).safeParse(req.body);
    if (
      !input.success ||
      input.data.kind !== 'role' ||
      isTemplateRole(req.params.id)
    )
      throw new WorkspaceError(422, 'Review the permissions first.');
    res.json(
      (await roleImpact(c, req.params.id, input.data, input.data.revision))
        .review,
    );
  });
  const save = definition.extend({
    reviewToken: z.string().length(64).optional(),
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
    const { currentPassword, revision, reviewToken, ...fields } = input.data;
    const create = req.params.id === 'new';
    if (create === (revision !== undefined))
      throw new WorkspaceError(422, 'Reload the role and try again.');
    const id = create ? randomUUID() : req.params.id;
    if (isTemplateRole(id))
      throw new WorkspaceError(409, 'Duplicate this template to customize it.');
    const ids = await change(
      res.locals,
      currentPassword,
      async (session, email) => {
        const impact =
          !create && fields.kind === 'role'
            ? await roleImpact(c, id, fields, revision!, session)
            : undefined;
        if (
          impact &&
          (reviewToken ||
            impact.review.people.length ||
            impact.review.pending.length) &&
          reviewToken !== impact.review.token
        )
          throw new WorkspaceError(
            409,
            'Review affected employees again before saving this role.',
          );
        if (create) {
          await c.accessRoles.insertOne(
            { _id: id, ...fields, revision: 1, archived: false },
            { session },
          );
        } else {
          const saved = await c.accessRoles.updateOne(
            {
              _id: id,
              personal: { $exists: false },
              revision,
              kind: fields.kind,
              archived: false,
            },
            { $set: fields, $inc: { revision: 1 } },
            { session },
          );
          if (!saved.matchedCount)
            throw new WorkspaceError(
              409,
              'This definition changed or is protected.',
            );
        }
        for (const { id: dependent, ...updated } of impact?.updates ?? []) {
          await c.accessRoles.updateOne(
            { _id: dependent, 'personal.liveId': id },
            { $set: updated, $inc: { revision: 1 } },
            { session },
          );
        }
        const ids =
          impact?.review.people
            .filter((person) => person.changed)
            .map((person) => person.id) ?? [];
        await expireAccounts(ids, session);
        if (!create && fields.kind === 'role')
          await c.workspaceInvitations.updateMany(
            {
              role: 'custom',
              accessRoleId: { $in: impact?.ids ?? [id] },
              status: 'pending',
            },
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
    if (isTemplateRole(req.params.id))
      throw new WorkspaceError(409, 'Built-in templates cannot be archived.');
    await change(
      res.locals,
      input.data.currentPassword,
      async (session, email) => {
        const id = req.params.id;
        const related = [
          id,
          ...(await c.accessRoles.distinct(
            '_id',
            { 'personal.liveId': id },
            { session },
          )),
        ];
        if (
          await c.users.findOne(
            { role: 'custom', accessRoleId: { $in: related } },
            { session },
          )
        )
          throw new WorkspaceError(
            409,
            'Reassign the accounts using this role first.',
          );
        const updated = await c.accessRoles.updateOne(
          {
            _id: id,
            personal: { $exists: false },
            revision: input.data.revision,
            archived: false,
          },
          { $set: { archived: true }, $inc: { revision: 1 } },
          { session },
        );
        if (!updated.matchedCount)
          throw new WorkspaceError(
            409,
            'This definition changed or is protected.',
          );
        await c.workspaceInvitations.updateMany(
          { role: 'custom', accessRoleId: { $in: related }, status: 'pending' },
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
        roleId: z.string().uuid().nullable().optional(),
        roleRevision: z.int().positive().optional(),
        personal: personalSelection.optional(),
        templateId: z.string().max(64).optional(),
        currentPassword: password,
      })
      .safeParse(req.body);
    if (
      !input.success ||
      [input.data.roleId, input.data.templateId, input.data.personal].filter(
        (value) => value !== undefined,
      ).length !== 1 ||
      (input.data.roleRevision && !input.data.roleId)
    )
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
        const roleId =
          input.data.roleId === null
            ? null
            : await selectedAccessRole(
                c,
                session,
                {
                  accessRoleId: input.data.roleId,
                  accessRoleRevision: input.data.roleRevision,
                  templateId: input.data.templateId,
                  personal: input.data.personal,
                },
                actor,
              );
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
    roleName: definition.name,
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
