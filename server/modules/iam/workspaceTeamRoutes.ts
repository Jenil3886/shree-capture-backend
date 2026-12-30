import { mountWorkspaceAudit } from '../activity-log/workspaceAuditRoutes.js';
import { readWorkspace } from '../workspace/workspaceRepository.js';
import { issueInvitation, securityNotice } from '../auth/invitation.js';
import { withinLimit } from '../../middleware/authRateLimit.js';
import { Router, type RequestHandler } from 'express';
import { type MongoClient } from 'mongodb';
import { z } from 'zod';
import { WorkspaceError, type Actor } from '../workspace/workspaceCommands.js';
import {
  isValidEmail,
  normalizeEmail,
  checkPassword,
} from '../auth/password.js';
import type { StudioCollections } from '../../database/database.js';
import type { WorkspaceAccessOptions } from '../auth/workspaceAccess.js';
export type { WorkspaceDocument } from '../workspace/workspaceRepository.js';

type Identity = Actor & { email: string };

export function workspacePasswordCheck(collections: StudioCollections) {
  const { users } = collections;
  async function verifyCurrentPassword(email: string, value: unknown) {
    if (!(await withinLimit(collections.limits, 'reauth:' + email, 15)))
      throw new WorkspaceError(429, 'Try again later.');
    const account = await users.findOne({
      _id: email,
      status: { $nin: ['suspended', 'deactivated'] },
    });
    if (
      typeof value !== 'string' ||
      !account ||
      !(await checkPassword(account.passwordHash, value))
    )
      throw new WorkspaceError(
        403,
        'Enter your current password to confirm this account change.',
      );
    return account;
  }

  return verifyCurrentPassword;
}

export function mountWorkspaceTeam(
  router: Router,
  collections: StudioCollections,
  access: WorkspaceAccessOptions & { studioOrigin?: string },
  client: MongoClient,
  recheckAccount: (email: string) => void,
  onlyOwner: RequestHandler,
  verifyCurrentPassword: ReturnType<typeof workspacePasswordCheck>,
) {
  const {
    workspaceData,
    users,
    workspaceSessions,
    workspaceInvitations,
    workspaceAudit,
    workspaceAccessLocks,
  } = collections;
  const getData = () => readWorkspace(workspaceData);
  async function audit(
    action: string,
    actor: string,
    target: string,
    result: 'success' | 'failure' = 'success',
  ) {
    await workspaceAudit.insertOne({
      action,
      actor,
      target,
      result,
      timestamp: new Date(),
    });
  }

  const manageInvites: RequestHandler = async (req, res, next) => {
    const actor = res.locals.workspaceActor;
    const account = await users.findOne({
      _id: actor.email,
      revision: res.locals.accountRevision,
      status: { $nin: ['suspended', 'deactivated'] },
    });
    if (!account || !['owner', 'manager'].includes(account.role)) {
      res.sendStatus(403);
      return;
    }
    if (
      req.method !== 'GET' &&
      !(await withinLimit(collections.limits, 'invite:' + actor.email, 20))
    ) {
      res.sendStatus(429);
      return;
    }
    res.locals.canInviteAdmins =
      account.role === 'owner' || account.inviteAdmins === true;
    next();
  };
  async function ownerChange(
    target: string,
    actor: string,
    patch: Record<string, unknown>,
    action: string,
  ) {
    try {
      await client.withSession((session) =>
        session.withTransaction(
          async () => {
            const update = { ...patch };
            await workspaceAccessLocks.updateOne(
              { _id: 'owner-bootstrap' },
              { $inc: { revision: 1 } },
              { upsert: true, session },
            );
            if (
              !(await users.findOne(
                {
                  _id: actor,
                  role: 'owner',
                  status: { $nin: ['suspended', 'deactivated'] },
                },
                { session },
              ))
            )
              throw new WorkspaceError(403, 'Owner access required.');
            const current = await users.findOne(
              { emailNormalized: target },
              { session },
            );
            if (!current)
              throw new WorkspaceError(404, 'Team account not found.');
            const unlink = update.memberId === null;
            if (unlink) delete update.memberId;
            if (
              update.memberId !== undefined ||
              (update.role === 'editor' && !update.teamAccess)
            ) {
              const memberId =
                typeof update.memberId === 'string'
                  ? update.memberId
                  : current.memberId;
              const workspace = await getData();
              if (
                !memberId ||
                !workspace.data.settings.team.some(
                  (member) =>
                    member.id === memberId &&
                    !member.inactive &&
                    (update.teamAccess === true || member.role === 'Editor'),
                )
              )
                throw new WorkspaceError(
                  422,
                  'Assign this account to a saved Studio team member with the Editor role first.',
                );
              update.memberId = memberId;
            }
            if (
              current.role === 'owner' &&
              ((update.role !== undefined && update.role !== 'owner') ||
                update.status === 'suspended' ||
                update.status === 'deactivated')
            ) {
              const activeOwners = await users.countDocuments(
                {
                  role: 'owner',
                  status: { $nin: ['suspended', 'deactivated'] },
                },
                { session },
              );
              if (activeOwners <= 1)
                throw new WorkspaceError(
                  409,
                  'This is the last active Owner. Promote another active member before changing or suspending this account.',
                );
            }
            await users.updateOne(
              { _id: current._id, revision: current.revision },
              {
                $set: update,
                ...(current.memberId &&
                (unlink ||
                  (update.memberId && update.memberId !== current.memberId))
                  ? { $addToSet: { previousMemberIds: current.memberId } }
                  : {}),
                ...(unlink ? { $unset: { memberId: '' as const } } : {}),
                $inc: { revision: 1 },
              },
              { session },
            );
            if (
              update.status === 'suspended' ||
              update.status === 'deactivated' ||
              (update.role &&
                !(update.role === 'manager' && update.inviteAdmins === true))
            ) {
              await workspaceInvitations.updateMany(
                {
                  invitedBy: current._id,
                  status: 'pending',
                  ...(update.role === 'manager'
                    ? { role: 'manager' as const }
                    : {}),
                },
                { $set: { status: 'revoked' } },
                { session },
              );
            }
            await workspaceSessions.deleteMany(
              { email: current._id },
              { session },
            );
            await workspaceAudit.insertOne(
              {
                actor,
                action,
                target,
                result: 'success',
                timestamp: new Date(),
              },
              { session },
            );
          },
          {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
          },
        ),
      );
      recheckAccount(target);
      void securityNotice(
        access.mail,
        target,
        'Account security settings changed',
      );
    } catch (error) {
      await workspaceAudit
        .insertOne({
          actor,
          action,
          target,
          result: 'failure',
          timestamp: new Date(),
        })
        .catch(() => undefined);
      throw error;
    }
  }

  async function memberRows() {
    const members = await users
      .find(
        {},
        {
          projection: {
            _id: 1,
            name: 1,
            role: 1,
            status: 1,
            lastLogin: 1,
            inviteAdmins: 1,
            emailNormalized: 1,
            createdAt: 1,
            memberId: 1,
            accessRoleId: 1,
          },
        },
      )
      .sort({ createdAt: 1 })
      .toArray();
    return members.map(({ _id, ...member }) => ({
      email: member.emailNormalized ?? _id,
      ...member,
      status: member.status ?? 'active',
    }));
  }
  async function invitationRows(actor: Identity) {
    const now = new Date();
    await workspaceInvitations.updateMany(
      { status: 'pending', expiresAt: { $lte: now } },
      { $set: { status: 'expired' } },
    );
    const invitations = await workspaceInvitations
      .find(
        {
          status: { $in: ['expired', 'pending'] },
          ...(actor.role === 'owner' ? {} : { invitedBy: actor.email }),
        },
        {
          projection: {
            _id: 1,
            name: 1,
            email: 1,
            role: 1,
            accessRoleId: 1,
            status: 1,
            memberId: 1,
            delivery: 1,
            createdAt: 1,
            expiresAt: 1,
          },
        },
      )
      .sort({ createdAt: -1 })
      .toArray();
    return invitations;
  }

  router.get('/team/members', onlyOwner, async (_req, res) => {
    res.json(await memberRows());
  });
  router.get('/team/invitations', manageInvites, async (_req, res) => {
    res.json(await invitationRows(res.locals.workspaceActor));
  });
  router.get('/team/roster', onlyOwner, async (_req, res) => {
    const row = await workspaceData.findOne(
      { _id: 'studio' },
      {
        projection: {
          'data.settings.team.id': 1,
          'data.settings.team.name': 1,
          'data.settings.team.inactive': 1,
        },
      },
    );
    res
      .set('Cache-Control', 'no-store')
      .json(
        (row?.data.settings.team ?? [])
          .filter((m) => !m.inactive)
          .map(({ id, name }) => ({ id, name })),
      );
  });
  router.get('/team/directory', manageInvites, async (req, res) => {
    const query = z
      .object({
        page: z.coerce.number().int().min(1).max(100000).default(1),
        q: z.string().max(200).default(''),
        role: z.string().max(30).optional(),
        status: z.string().max(30).optional(),
        section: z.literal('invitations').optional(),
      })
      .safeParse(req.query);
    if (!query.success) return res.sendStatus(400);
    const actor = res.locals.workspaceActor;
    const [members, links] = await Promise.all([
      actor.role === 'owner' ? memberRows() : [],
      invitationRows(actor),
    ]);
    const seen = new Set(members.map((m) => m.email));
    const invites = links
      .filter((link) => {
        if (seen.has(link.email)) return false;
        seen.add(link.email);
        return true;
      })
      .map((link) => ({
        ...link,
        status:
          link.status === 'pending' && link.expiresAt > new Date()
            ? 'invited'
            : 'expired',
      }));
    const { page, q, role, status, section } = query.data;
    const items = (
      section === 'invitations' ? invites : [...members, ...invites]
    ).filter(
      (m) =>
        (!role || role === m.role) &&
        (!status || status === m.status) &&
        (m.email + ' ' + (m.name || ''))
          .toLowerCase()
          .includes(q.trim().toLowerCase()),
    );
    res.set('Cache-Control', 'no-store').json({
      items: items.slice((page - 1) * 25, page * 25),
      total: items.length,
      inviteAdmins: res.locals.canInviteAdmins,
    });
  });
  router.get('/team/sessions', onlyOwner, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const sessions = await workspaceSessions
      .find(
        { expiresAt: { $gt: new Date() }, replacedAt: { $exists: false } },
        {
          projection: { email: 1, role: 1, expiresAt: 1, createdAt: 1 },
        },
      )
      .sort({ createdAt: -1 })
      .toArray();
    res.json(
      sessions.map(({ _id, ...session }) => ({
        id: _id,
        ...session,
        current: _id === res.locals.currentSessionId,
      })),
    );
  });
  mountWorkspaceAudit(router, collections);
  router.get('/team/delegation', manageInvites, (_req, res) => {
    res.json({ inviteAdmins: res.locals.canInviteAdmins });
  });
  router.post('/team/invitations', manageInvites, async (req, res) => {
    const actor = res.locals.workspaceActor.email;
    const parsed = z
      .object({
        email: z.string().trim().max(254),
        role: z.enum(['manager', 'editor', 'portfolio-editor']),
        name: z.string().max(120).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success)
      throw new WorkspaceError(
        422,
        'Choose Admin or Team Member and enter a valid email.',
      );
    if (parsed.data.role === 'portfolio-editor')
      await verifyCurrentPassword(actor, req.body.currentPassword);
    const result = await issueInvitation(collections, client, access, {
      ...parsed.data,
      actor,
      revision: res.locals.accountRevision,
    });
    res.status(201).json(result);
  });
  router.post(
    '/team/invitations/:id/resend',
    manageInvites,
    async (req, res) => {
      const actor = res.locals.workspaceActor.email;
      const old = await workspaceInvitations.findOne({ _id: req.params.id });
      if (
        !old ||
        old.bootstrap ||
        old.role === 'owner' ||
        (res.locals.workspaceActor.role !== 'owner' && old.invitedBy !== actor)
      )
        throw new WorkspaceError(403, 'Cannot resend this invitation.');
      const result = await issueInvitation(collections, client, access, {
        actor,
        email: old.email,
        name: old.name,
        role: old.role,
        memberId: old.memberId,
        accessRoleId: old.accessRoleId,
        resend: old._id,
        revision: res.locals.accountRevision,
      });
      res.status(201).json(result);
    },
  );
  router.post(
    '/team/invitations/:id/revoke',
    manageInvites,
    async (req, res) => {
      const actor = res.locals.workspaceActor.email;
      await verifyCurrentPassword(actor, req.body?.currentPassword);
      const old = await workspaceInvitations.findOneAndUpdate(
        {
          _id: req.params.id,
          status: 'pending',
          ...(res.locals.workspaceActor.role === 'owner'
            ? {}
            : {
                invitedBy: actor,
                role: {
                  $in: res.locals.canInviteAdmins
                    ? ['manager', 'editor']
                    : ['editor'],
                },
              }),
        },
        { $set: { status: 'revoked' } },
      );
      if (!old) throw new WorkspaceError(409, 'No pending invitation.');
      await audit('invitation.revoke', actor, old.email);
      res.status(204).end();
    },
  );
  router.post('/team/members/:email/revoke', onlyOwner, async (req, res) => {
    const actor = res.locals.workspaceActor.email;
    await verifyCurrentPassword(actor, req.body?.currentPassword);
    await ownerChange(
      normalizeEmail(String(req.params.email)),
      actor,
      { sessionsRevokedAt: new Date() },
      'session.revoke-all',
    );
    res.status(204).end();
  });
  router.post('/team/transfer', onlyOwner, async (req, res) => {
    const actor = String(res.locals.workspaceActor.email);
    const owner = await verifyCurrentPassword(actor, req.body?.currentPassword);
    const target = normalizeEmail(String(req.body?.email ?? ''));
    await client.withSession((session) =>
      session.withTransaction(async () => {
        await workspaceAccessLocks.updateOne(
          { _id: 'owner-bootstrap' },
          { $inc: { revision: 1 } },
          { session, upsert: true },
        );
        const next = await users.findOne(
          { emailNormalized: target, role: 'manager', status: 'active' },
          { session },
        );
        if (
          !next ||
          owner.role !== 'owner' ||
          !(
            await users.updateOne(
              { _id: actor, role: 'owner', revision: owner.revision },
              {
                $set: { role: 'manager', inviteAdmins: false },
                $inc: { revision: 1 },
              },
              { session },
            )
          ).modifiedCount
        )
          throw new WorkspaceError(409, 'Choose an active Admin.');
        await users.updateOne(
          { _id: next._id },
          {
            $set: { role: 'owner', inviteAdmins: false },
            $inc: { revision: 1 },
          },
          { session },
        );
        await workspaceInvitations.updateMany(
          { invitedBy: actor, status: 'pending', role: { $ne: 'editor' } },
          { $set: { status: 'revoked' } },
          { session },
        );
        await workspaceSessions.deleteMany(
          { email: { $in: [actor, next._id] } },
          { session },
        );
        await workspaceAudit.insertOne(
          {
            actor,
            target,
            action: 'ownership.transfer',
            timestamp: new Date(),
            result: 'success',
          },
          { session },
        );
      }),
    );
    recheckAccount(target);
    recheckAccount(owner.emailNormalized);
    for (const email of [target, owner.emailNormalized])
      void securityNotice(access.mail, email, 'Studio ownership changed');
    res.status(204).end();
  });
  router.patch('/team/members/:email/role', onlyOwner, async (req, res) => {
    const actor = String(res.locals.workspaceActor.email);
    await verifyCurrentPassword(actor, req.body?.currentPassword);
    const encodedEmail = Array.isArray(req.params.email)
      ? req.params.email[0]
      : req.params.email;
    const target = normalizeEmail(encodedEmail);
    if (!isValidEmail(target))
      throw new WorkspaceError(422, 'Enter a valid account email.');
    if (target === normalizeEmail(actor))
      throw new WorkspaceError(
        403,
        'You cannot change your own role. Ask another Owner to make this change.',
      );
    const current = await users.findOne(
      { emailNormalized: target },
      { projection: { role: 1 } },
    );
    if (!current) throw new WorkspaceError(404, 'Team account not found.');
    const requestedRole = req.body?.role;
    const role =
      typeof requestedRole === 'string' ? requestedRole : current.role;
    if (
      role === 'owner' ||
      !['manager', 'editor', 'portfolio-editor'].includes(role)
    )
      throw new WorkspaceError(422, 'Choose a valid role.');
    await ownerChange(
      target,
      actor,
      {
        role,
        teamAccess: role === 'editor',
        inviteAdmins: role === 'manager' && req.body?.inviteAdmins === true,
        ...(role === 'editor' &&
          (req.body?.memberId === null ||
            typeof req.body?.memberId === 'string') && {
            memberId: req.body.memberId,
          }),
      },
      requestedRole ? 'member.role.change' : 'member.assignment.change',
    );
    res.status(204).end();
  });
  router.patch('/team/members/:email/status', onlyOwner, async (req, res) => {
    const actor = String(res.locals.workspaceActor.email);
    await verifyCurrentPassword(actor, req.body?.currentPassword);
    const encodedEmail = Array.isArray(req.params.email)
      ? req.params.email[0]
      : req.params.email;
    const target = normalizeEmail(encodedEmail);
    if (!isValidEmail(target))
      throw new WorkspaceError(422, 'Enter a valid account email.');
    if (target === normalizeEmail(actor))
      throw new WorkspaceError(
        403,
        'You cannot suspend your own account. Ask another Owner to make this change.',
      );
    const status = req.body?.status;
    if (
      status !== 'active' &&
      status !== 'suspended' &&
      status !== 'deactivated'
    )
      throw new WorkspaceError(422, 'Choose active or suspended.');
    await ownerChange(
      target,
      actor,
      { status },
      status === 'deactivated'
        ? 'member.deactivate'
        : status === 'suspended'
          ? 'member.suspend'
          : 'member.reactivate',
    );
    res.status(204).end();
  });
  router.post('/team/sessions/revoke', onlyOwner, async (req, res) => {
    const actor = String(res.locals.workspaceActor.email);
    await verifyCurrentPassword(actor, req.body?.currentPassword);
    const id =
      typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
    const session = await workspaceSessions.findOne({
      _id: id,
      replacedAt: { $exists: false },
    });
    if (!session)
      throw new WorkspaceError(404, 'Session not found or already signed out.');
    await workspaceSessions.deleteOne({ _id: id });
    recheckAccount(session.email);
    await audit('session.revoke', actor, session.email);
    res.status(204).end();
  });
  router.post('/team/sessions/revoke-all', async (req, res) => {
    const actor = String(res.locals.workspaceActor.email);
    const account = await verifyCurrentPassword(
      actor,
      req.body?.currentPassword,
    );
    await workspaceSessions.deleteMany({ email: account._id });
    recheckAccount(account._id);
    await audit('session.revoke-all', actor, account._id);
    res.status(204).end();
  });
  router.get('/editors', onlyOwner, async (_req, res) => {
    const items = await users
      .find({ role: 'editor' }, { projection: { _id: 1, memberId: 1 } })
      .toArray();
    res.json(
      items.map((item) => ({ email: item._id, memberId: item.memberId })),
    );
  });
  router.post('/editors', onlyOwner, (_req, res) =>
    res.status(410).json({
      message:
        'Direct password assignment is disabled. Send a Team & Access invitation instead.',
    }),
  );
  router.post('/editors/revoke', onlyOwner, (_req, res) =>
    res.status(410).json({
      message:
        'Use Team & Access to suspend the member and revoke their sessions.',
    }),
  );
}
