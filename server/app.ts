import { editorialRoutes } from './modules/editorial-media/routes.js';
import { indexEditorialMedia } from './modules/editorial-media/model.js';
import { websiteRoutes } from './modules/website/routes.js';
import { ensureWebsiteIndexes } from './modules/website/storage.js';
import type { PublicationVerifier } from './modules/website/publication.js';
import { brandingRoutes } from './modules/settings/brandingAssets.js';
import { mountHealthRoutes } from './infrastructure/health/healthRoutes.js';
import { mountApiOrigins } from './middleware/apiOrigins.js';
import { mountApiBody } from './middleware/apiBody.js';
import { handleError } from './middleware/requestError.js';
import { startupStep } from './database/startupDatabase.js';
import { customGrant } from './modules/iam/iamRecords.js';
import { verifyCustomWrite } from './modules/iam/iamRoles.js';
import { WorkspaceError } from './modules/workspace/workspaceCommands.js';
import { retireLegacyWorker } from './modules/workspace/legacyFrontend.js';
import { environmentMode, isProduction } from './config/environment.js';
import type { createClientEnquiryPilot } from './modules/clients/clientEnquiryPilot.js';
import { issueInvitation } from './modules/auth/invitation.js';
import { samplePackageRoutes } from './modules/packages/samplePackageRoutes.js';
import { addReviewIndex } from './infrastructure/health/readiness.js';
import { reconciliation } from './modules/billing/reconciliation.js';
import { bookingOperations } from './modules/bookings/bookingOperations.js';
import {
  ensureQuotationIndexes,
  quotationService,
} from './modules/quotations/quotationService.js';
import type { QuotationRuntime } from './infrastructure/documents/quotationArtifacts.js';
import {
  publicQuotationRoutes,
  staffQuotationRoutes,
} from './modules/quotations/quotationRoutes.js';
import { installRequestLogging } from './middleware/httpLog.js';
import {
  errorDetails,
  serviceFailure,
  serviceLog,
} from './infrastructure/logging/serviceLog.js';
import {
  backupManagement,
  type BackupConfig,
} from './infrastructure/backup/backupManagement.js';
import { systemHealth } from './infrastructure/health/systemHealth.js';

import express from 'express';
import type { Db } from 'mongodb';
import {
  ensureStudioIndexes,
  migrateStudioUsers,
  migrateInvitationBindings,
  studioCollections,
} from './database/database.js';
import { photoRoutes } from './modules/media/photos.js';
import { websiteEnquiries } from './modules/enquiries/websiteEnquiries.js';
import {
  workspaceAuth,
  type WorkspaceAuthOptions,
} from './modules/auth/workspaceAuth.js';
import { seedPhotoPlacements } from './database/seed/seed.js';
import type { PhotoStorage } from './infrastructure/storage/cloudinary.js';
import type { WorkspaceAccessOptions } from './modules/auth/workspaceAccess.js';

export async function createApp({
  db,
  auth,
  workspaceAccess,
  storage,
  trustProxy = 0,
  clientEnquiryPilot,
  clientEnquiryCandidate = false,
  clientEnquiryEpoch,
  quotationRuntime,
  backupStatusFile,
  backupOptions,
  storageThresholds,
  verifySmtp,
  verifyEmail,
  emailProvider,
  frontendErrorReporting = false,
  websitePublication,
}: {
  db: Db;
  auth: WorkspaceAuthOptions;
  workspaceAccess: WorkspaceAccessOptions;
  storage?: PhotoStorage;
  trustProxy?: number;
  clientEnquiryCandidate?: boolean;
  clientEnquiryEpoch?: number;
  clientEnquiryPilot?: ReturnType<typeof createClientEnquiryPilot>;
  quotationRuntime?: QuotationRuntime;
  backupStatusFile?: string;
  backupOptions?: BackupConfig;
  verifySmtp?: () => Promise<unknown>;
  verifyEmail?: () => Promise<unknown>;
  emailProvider?: string;
  storageThresholds?: { warning: number; critical: number };
  frontendErrorReporting?: boolean;
  websitePublication?: PublicationVerifier & {
    publisher?: import('./modules/website/publishing/jobs.js').Source;
  };
}) {
  if (websitePublication && environmentMode() !== 'test')
    throw new Error(
      'A local website artifact verifier requires a test fixture.',
    );
  const app = express();
  installRequestLogging(app, {
    origin: auth.origin,
    studioOrigin: auth.studioOrigin,
    quotationOrigin: quotationRuntime?.origin,
  });
  const collections = studioCollections(db);
  const startBackgroundTasks: (() => void)[] = [];
  if (
    clientEnquiryEpoch !== undefined &&
    (!clientEnquiryCandidate ||
      !Number.isSafeInteger(clientEnquiryEpoch) ||
      clientEnquiryEpoch < 1)
  )
    throw new Error('Invalid synthetic authority epoch.');
  if (clientEnquiryCandidate && !clientEnquiryPilot)
    throw new Error('Candidate readers require the isolated pilot.');
  if (clientEnquiryPilot) {
    const isLoopbackOrigin = (origin?: string) =>
      !!origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin);
    if (
      clientEnquiryPilot.source !== db ||
      !isLoopbackOrigin(auth.origin) ||
      !isLoopbackOrigin(auth.studioOrigin) ||
      workspaceAccess.mail ||
      workspaceAccess.initialAdminEmail ||
      storage ||
      quotationRuntime
    )
      throw new Error(
        'Client and enquiry pilot requires isolated local HTTP with delivery disabled.',
      );
    if (clientEnquiryCandidate) {
      collections.pilotReaders = clientEnquiryPilot.native;
      if (clientEnquiryEpoch !== undefined)
        collections.pilotWriter = {
          epoch: clientEnquiryEpoch,
          command: clientEnquiryPilot.authority.command,
          intake: clientEnquiryPilot.authority.intake,
        };
    } else collections.workspaceData = clientEnquiryPilot.guarded;
  }
  if (clientEnquiryPilot) {
    app.use((req, res, next) => {
      if (
        req.socket.remoteAddress === '127.0.0.1' ||
        req.socket.remoteAddress === '::ffff:127.0.0.1'
      )
        next();
      else res.sendStatus(404);
    });
  }
  if (clientEnquiryCandidate)
    app.use((req, res, next) => {
      const allowed =
        /^\/api\/workspace\/(?:clients(?:\/[a-zA-Z0-9_-]+)?|sales\/enquiries)$/;
      if (
        (req.method === 'GET' && allowed.test(req.path)) ||
        (req.method === 'POST' &&
          (['/api/workspace/login', '/api/workspace/clients/options'].includes(
            req.path,
          ) ||
            (!!collections.pilotWriter &&
              (req.path === '/api/enquiries' ||
                (req.path === '/api/workspace/commands' &&
                  req.query.response === 'receipt')))))
      )
        next();
      else res.sendStatus(404);
    });
  await ensureStudioIndexes(collections);
  await ensureWebsiteIndexes(db);
  await indexEditorialMedia(db);
  const migrated = await startupStep('accounts.migrate', () =>
    migrateStudioUsers(db, collections),
  );
  await startupStep('invitations.migrate', () =>
    migrateInvitationBindings(collections),
  );
  if (migrated)
    serviceLog('info', 'auth.accounts.migrated', { count: migrated });
  if (!isProduction())
    await startupStep('photos.seed', () =>
      seedPhotoPlacements(collections.photos),
    );
  const backups = backupManagement(
    backupOptions,
    collections,
    db.databaseName,
    quotationRuntime?.storageDirectory,
  );
  const health = systemHealth(db, {
    ...storageThresholds,
    backupSummary: backupOptions ? backups.summary : undefined,
    checks: {
      email: verifyEmail ?? verifySmtp,
      cloudinary: storage?.verify,
    },
    email: Boolean(workspaceAccess.mail),
    emailProvider,
    cloudinary: Boolean(storage),
    renderer: Boolean(quotationRuntime),
    documentDirectory: quotationRuntime?.storageDirectory,
    backupStatusFile,
  });
  if (quotationRuntime?.storageDirectory) health.observe('renderer', true);
  if (workspaceAccess.mail) {
    const mail = workspaceAccess.mail;
    async function observeMail<T>(
      event: 'verify' | 'send',
      run: () => Promise<T>,
    ) {
      try {
        const result = await run();
        health.observe('email', true);
        return result;
      } catch (error) {
        health.observe('email', false);
        serviceFailure('warn', 'email.' + event + '.failure', error, {
          provider: emailProvider,
        });
        throw error;
      }
    }
    workspaceAccess = {
      ...workspaceAccess,
      mail: {
        verify: () => observeMail('verify', () => mail.verify()),
        send: (...args) => observeMail('send', () => mail.send(...args)),
      },
    };
  }
  if (quotationRuntime) {
    const renderer = quotationRuntime.renderer;
    async function observeRender(run: () => Promise<Buffer>) {
      try {
        const bytes = await run();
        health.observe('renderer', true);
        return bytes;
      } catch (error) {
        health.observe('renderer', false);
        serviceFailure('warn', 'documents.render.failure', error);
        throw error;
      }
    }
    quotationRuntime = {
      ...quotationRuntime,
      renderer: {
        version: renderer.version,
        render: (content) => observeRender(() => renderer.render(content)),
        ...(renderer.renderDocument && {
          renderDocument: (
            html: Parameters<NonNullable<typeof renderer.renderDocument>>[0],
          ) => observeRender(() => renderer.renderDocument!(html)),
        }),
      },
    };
  }
  if (workspaceAccess.initialAdminEmail) {
    const initialize = () =>
      issueInvitation(
        collections,
        db.client,
        { ...workspaceAccess, studioOrigin: auth.studioOrigin },
        {
          email: workspaceAccess.initialAdminEmail!,
          actor: 'system',
          role: 'owner',
          bootstrap: true,
        },
      );
    // Only the transaction winner dispatches. A retry rotates the token.
    if (workspaceAccess.mail) {
      await startupStep('owner.bootstrap', initialize);
      startBackgroundTasks.push(() => {
        const timer = setInterval(() => {
          void initialize().catch((error: unknown) =>
            serviceLog(
              'warn',
              'auth.owner-setup.retry.failure',
              errorDetails(error),
            ),
          );
        }, 65000);
        timer.unref();
        setTimeout(() => clearInterval(timer), 200000).unref();
        app.once('shutdown', () => clearInterval(timer));
      });
    } else serviceLog('warn', 'auth.owner-setup.email-unconfigured', {});
  }
  const workspace = workspaceAuth(
    collections,
    { ...auth, portfolioOnStudioOrigin: true },
    db.client,
    workspaceAccess,
  );

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy-Report-Only':
        "default-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:",
    });
    next();
  });
  app.set('trust proxy', trustProxy);
  app.once('shutdown', workspace.closeSessionStreams);
  if (quotationRuntime) {
    await ensureQuotationIndexes(collections);
    const quotations = quotationService(
      collections,
      db.client,
      quotationRuntime,
    );
    const staff = staffQuotationRoutes(
      quotations,
      quotationRuntime,
      collections,
    );
    if (!isProduction())
      staff.use(
        '/operations',
        await bookingOperations(db, collections, quotations, quotationRuntime),
      );
    if (!isProduction()) {
      await addReviewIndex(db);
      staff.use(
        '/historical/review',
        reconciliation(db, collections, quotationRuntime),
      );
    }
    app.locals.staffQuotations = staff;
    app.use(publicQuotationRoutes(quotations, collections, quotationRuntime));
    startBackgroundTasks.push(() => {
      quotations.kickArtifacts();
      const timer = setInterval(quotations.kickArtifacts, 30_000);
      timer.unref();
      app.once('shutdown', () => {
        clearInterval(timer);
        quotations.stopArtifacts();
      });
    });
  }

  mountHealthRoutes(app, health);
  mountApiOrigins(app, auth);
  mountApiBody(app);
  const samplePackages = await samplePackageRoutes(
    db,
    auth.origin,
    quotationRuntime,
  );
  app.locals.staffPackages = samplePackages.staff;
  if (frontendErrorReporting) {
    let reset = 0;
    let reports = 0;
    app.post('/api/frontend-errors', (req, res) => {
      const { application, kind } = req.body ?? {};
      if (
        !['studio', 'website'].includes(application) ||
        !['render', 'runtime', 'rejection'].includes(kind) ||
        (application === 'studio' && req.get('Origin') !== auth.studioOrigin)
      ) {
        res.sendStatus(400);
        return;
      }
      const now = Date.now();
      if (now >= reset) {
        reports = 0;
        reset = now + 60_000;
      }
      if (reports < 10) {
        reports++;
        serviceLog('warn', 'frontend.error', {
          requestId: res.locals.requestId,
          application,
          kind,
        });
      }
      res.status(204).end();
    });
  }
  app.use('/api/packages', samplePackages.publicRoutes);
  app.use('/api/enquiries', websiteEnquiries(collections, auth.origin));
  app.use('/api/studio', workspace.portfolio);
  const healthPath = '/api/workspace/system-health';
  const backupPath = '/api/workspace/backups';
  app.use(
    [healthPath, backupPath],
    (_req, res, next) => {
      res.set('Cache-Control', 'private, no-store');
      next();
    },
    workspace.requireSession,
    (_req, res, next) => {
      if (res.locals.workspaceActor.role !== 'owner') {
        res.status(403).json({ message: 'Studio Owner access required.' });
        return;
      }
      next();
    },
  );
  app.use(backupPath, backups.router);
  app.get(healthPath, async (_req, res) => {
    res.json(await health.overview());
  });
  app.post(healthPath + '/verify', async (req, res) => {
    const provider = req.body?.provider;
    if (provider !== 'email' && provider !== 'cloudinary') {
      res.status(400).json({ message: 'Select email or Cloudinary.' });
      return;
    }
    const status = await health.verify(provider);
    if (status !== 200) {
      res.status(status).json({
        message:
          status === 429
            ? 'Please wait 30 seconds before verifying again.'
            : 'Verification is not configured.',
      });
      return;
    }
    res.json(await health.overview());
  });
  app.use(
    '/api/branding',
    brandingRoutes(db, workspace.requireSession, auth.studioOrigin),
  );
  const website = websiteRoutes(
    db,
    collections,
    workspace.requireSession,
    auth.studioOrigin,
    websitePublication,
  );
  const editorial = editorialRoutes(
    db,
    collections,
    workspace.requireSession,
    auth.studioOrigin,
  );
  app.use('/api/workspace/editorial-media', editorial.staff);
  app.use('/api/editorial-media', editorial.publicRoutes);
  app.use('/api/workspace/website', website.staff);
  app.use('/api/website', website.publicRoutes);
  app.use('/api/workspace', workspace.router);
  if (quotationRuntime?.storageDirectory && environmentMode() !== 'test') {
    void health.documentStorage();
    const storageMonitor = setInterval(
      () => void health.documentStorage(),
      300_000,
    );
    storageMonitor.unref();
    app.once('shutdown', () => clearInterval(storageMonitor));
  }
  app.use(
    '/api/photos',
    photoRoutes(
      collections.photos,
      workspace.requireMediaEditor,
      storage,
      (ok) => health.observe('cloudinary', ok),
      (res, placement, save) => {
        if (res.locals.workspaceActor.role !== 'custom') return save();
        return db.client.withSession((session) =>
          session.withTransaction(async () => {
            const actor = await verifyCustomWrite(
              collections,
              session,
              res.locals as Parameters<typeof verifyCustomWrite>[2],
            );
            const grant = customGrant(actor, 'media');
            if (grant?.scope !== 'all' || !grant.edit)
              throw new WorkspaceError(403, 'Website photo access changed.');
            const result = await save(session);
            if (result)
              await collections.workspaceAudit.insertOne(
                {
                  actor: actor.email,
                  action: 'photos.replace',
                  category: 'business',
                  target: placement,
                  timestamp: new Date(),
                  result: 'success',
                },
                { session },
              );
            return result;
          }),
        );
      },
    ),
  );
  app.use('/api', (_req, res) =>
    res.status(404).json({ message: 'Endpoint not found.' }),
  );

  retireLegacyWorker(app, auth.studioOrigin);
  // Only named legacy frontend locations redirect. API and quotation routes
  // have already been handled above. Never turn unknown API errors into HTML.
  app.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method) || !auth.studioOrigin)
      return next();
    if (
      !/^\/(?:$|studio(?:\/|$)|portfolio(?:\/|$)|dashboard(?:\/|$)|settings(?:\/|$)|profile(?:\/|$)|estimates(?:\/|$)|clients(?:\/|$)|bookings(?:\/|$)|payments(?:\/|$)|documents(?:\/|$)|team(?:[-/]|$)|calendar(?:\/|$)|assignments(?:\/|$)|delivery(?:\/|$)|expenses(?:\/|$)|profit-loss(?:\/|$)|activity-log(?:\/|$)|enquiries(?:\/|$)|media(?:\/|$))/.test(
        req.path,
      )
    )
      return next();
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.redirect(302, new URL(req.originalUrl, auth.studioOrigin).href);
  });

  app.use(handleError);
  // Background jobs should not compete with required initialization.
  for (const start of startBackgroundTasks) start();
  return app;
}
// jenil
