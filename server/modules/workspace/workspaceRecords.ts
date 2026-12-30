import {
  mountWorkspaceTeam,
  workspacePasswordCheck,
} from '../iam/workspaceTeamRoutes.js';
import { mountWorkspaceDocuments } from '../documents/workspaceDocumentRoutes.js';
import { mountWorkspaceReports } from '../reports/workspaceReportRoutes.js';
import { mountWorkspaceDashboard } from './workspaceDashboardRoutes.js';
import {
  commitWorkspaceCommand,
  commandRequest,
  type CommandActor,
  type DelegatedContext,
} from './workspaceCommit.js';
import { readWorkspace } from './workspaceRepository.js';
import { customSalesCommand } from '../iam/iamSales.js';
import { requestFailure } from '../../infrastructure/logging/serviceLog.js';
import { iamRoleRoutes } from '../iam/iamRoles.js';
import { operationsRoutes } from '../bookings/operations.js';
import { salesRoutes } from '../sales/sales.js';
import { clientRoutes } from '../clients/clients.js';
import { structuredEstimateRoutes } from '../estimates/structuredEstimateRoutes.js';
import { Router, type RequestHandler } from 'express';
import { type MongoClient } from 'mongodb';
import { assignmentRoutes } from '../assignments/assignments.js';
import { personalWork } from '../assignments/personalWork.js';
import { teamPayRoutes } from '../team-payments/teamPay.js';
import { billingRoutes } from '../billing/billing.js';
import { editingRoutes } from '../editing/editing.js';
import { memberRoutes } from '../team-members/teamMembers.js';
import {
  isDelegatedLegacyCommand,
  blankWorkspace,
  viewFor,
  WorkspaceError,
  type Actor,
} from './workspaceCommands.js';
import type { StudioCollections } from '../../database/database.js';
import type { WorkspaceAccessOptions } from '../auth/workspaceAccess.js';
import { hasPermission } from '../iam/permissions.js';
export type { WorkspaceDocument } from './workspaceRepository.js';

type Identity = Actor & { email: string };
export function workspaceRecords(
  collections: StudioCollections,
  access: WorkspaceAccessOptions & { studioOrigin?: string },
  client: MongoClient,
  recheckAccount: (email: string) => void,
) {
  const { workspaceData } = collections;
  const router = Router();
  const getData = () => readWorkspace(workspaceData);

  // Both routes return the broad legacy payload, including command replays.
  function requireWorkspaceRead(actor: Identity) {
    if (
      ![
        'clients',
        'enquiries',
        'estimates',
        'bookings',
        'calendar',
        'delivery',
        'finance',
        'documents',
        'members',
      ].every((area) => hasPermission(actor.role, area + '.read'))
    )
      throw new WorkspaceError(403, 'Workspace access required.');
  }

  const onlyOwner: RequestHandler = (_req, res, next) => {
    if (res.locals.workspaceActor?.role !== 'owner') {
      res
        .status(403)
        .json({ message: 'This action requires Studio Owner access.' });
      return;
    }
    next();
  };
  const verifyCurrentPassword = workspacePasswordCheck(collections);
  router.use(
    '/team/access-roles',
    iamRoleRoutes(collections, client, verifyCurrentPassword, recheckAccount),
  );
  router.get('/my-shoots', async (_req, res) => {
    const actor = res.locals.workspaceActor;
    if (actor.role !== 'editor') {
      res.sendStatus(403);
      return;
    }
    if (!actor.memberId) {
      res.json([]);
      return;
    }
    const rows = await collections.workAssignments
      .find(
        {
          memberId: actor.memberId,
          'scope.kind': { $ne: 'editing' },
          status: { $in: ['Confirmed', 'In progress', 'Submitted'] },
        },
        {
          projection: {
            _id: 0,
            project: 1,
            role: 1,
            'intervals.eventId': 1,
            'intervals.name': 1,
            'intervals.venue': 1,
            'intervals.start': 1,
            'intervals.end': 1,
            'intervals.report': 1,
            'intervals.allDay': 1,
            status: 1,
          },
        },
      )
      .toArray();
    res.json(rows);
  });
  mountWorkspaceReports(router, collections, client);
  router.get('/my-work', personalWork(collections));
  mountWorkspaceDashboard(router, collections, client, onlyOwner);
  router.use('/quotations', (req, res, next) => {
    const staff = req.app.locals.staffQuotations as RequestHandler | undefined;
    if (staff) {
      staff(req, res, next);
      return;
    }
    if (req.method === 'GET' && req.path === '/status') {
      res.json({ enabled: false });
      return;
    }
    throw new WorkspaceError(404, 'Quotation lifecycle is unavailable.');
  });
  router.use('/packages', (req, res, next) =>
    req.app.locals.staffPackages(req, res, next),
  );
  router.use(
    '/structured-estimates',
    structuredEstimateRoutes(collections, client),
  );
  router.use('/team-payments', teamPayRoutes(collections, client));
  router.use('/billing', billingRoutes(collections, client));
  router.use('/editing', editingRoutes(collections, client));
  router.use('/assignments', assignmentRoutes(collections, client));
  router.use(
    '/members',
    memberRoutes(
      collections,
      client,
      verifyCurrentPassword,
      access,
      recheckAccount,
    ),
  );
  router.use('/operations', operationsRoutes(collections, client));
  router.use('/sales', salesRoutes(collections, client));
  router.use('/clients', clientRoutes(collections, client));
  router.get('/records', async (_req, res) => {
    const actor = res.locals.workspaceActor as Identity;
    if (actor.role === 'editor') {
      const row = await workspaceData.findOne(
        { _id: 'studio' },
        { projection: { _id: 0, revision: 1 } },
      );
      res.json({ revision: row?.revision ?? 0, data: blankWorkspace() });
      return;
    }
    requireWorkspaceRead(actor);
    const { data, revision } = await getData();
    res.json({ revision, data: viewFor(data, actor) });
  });
  router.post('/commands', async (req, res) => {
    const custom = res.locals.workspaceActor.role === 'custom';
    if (
      custom &&
      !isDelegatedLegacyCommand(req.body?.command?.type) &&
      !['client.create', 'lead.create', 'lead.followup'].includes(
        req.body?.command?.type,
      )
    )
      throw new WorkspaceError(403, 'This action requires additional access.');
    if (!custom) requireWorkspaceRead(res.locals.workspaceActor);
    const body = commandRequest.safeParse(req.body);
    if (!body.success) {
      const issue = body.error.issues[0];
      res.status(422).json({
        message: `Check ${issue?.path.join('.') || 'the form'}: ${issue?.message || 'invalid value'}.`,
      });
      return;
    }
    if (custom && isDelegatedLegacyCommand(body.data.command.type)) {
      if (collections.pilotWriter)
        throw new WorkspaceError(
          403,
          'This action is unavailable under the rehearsal writer.',
        );
      const result = await commitWorkspaceCommand(
        { collections, client },
        workspaceData,
        body.data,
        res.locals.workspaceActor as CommandActor,
        res.locals as DelegatedContext,
      );
      res.json({ revision: result.revision, result: result.result });
      return;
    }
    if (custom) {
      res.json(
        await customSalesCommand(
          collections,
          client,
          body.data,
          res.locals as Parameters<typeof customSalesCommand>[3],
        ),
      );
      return;
    }
    if (collections.pilotWriter) {
      if (body.data.command.type === 'client.updateContact')
        throw new WorkspaceError(
          403,
          'This action is unavailable under the rehearsal writer.',
        );
      const result = await collections.pilotWriter.command(
        { ...body.data, epoch: collections.pilotWriter.epoch },
        res.locals.workspaceActor as Identity,
      );
      res.json({ revision: result.revision, result: result.result });
      return;
    }
    const saved = await commitWorkspaceCommand(
      { collections, client },
      workspaceData,
      body.data,
      res.locals.workspaceActor as Identity,
    );
    if (
      (body.data.command.type.startsWith('client.') ||
        /^(lead|quote|booking|delivery|payment|bill|shoot|settings|expense)\./.test(
          body.data.command.type,
        )) &&
      req.query.response === 'receipt'
    ) {
      res.json({
        revision: saved.revision,
        result: { id: saved.result.id, clientId: saved.result.clientId },
      });
      return;
    }
    res.json(saved);
  });
  mountWorkspaceDocuments(router, collections, client, onlyOwner);
  mountWorkspaceTeam(
    router,
    collections,
    access,
    client,
    recheckAccount,
    onlyOwner,
    verifyCurrentPassword,
  );
  router.use(
    (
      error: unknown,
      _req: unknown,
      res: import('express').Response,
      next: import('express').NextFunction,
    ) => {
      if (!(error instanceof WorkspaceError)) {
        next(error);
        return;
      }
      requestFailure(error);
      res.status(error.status).json({ message: error.message });
    },
  );
  return router;
}
