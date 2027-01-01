import { publishingRoutes, type Source } from './publishing/jobs.js';
import { publicBusinessContact } from '../enquiries/businessContact.js';
import { pathFor } from './content.js';
import { protectedPath } from './seoRoutes.js';
import { seoInventory } from './seoInventory.js';
import { Router, type RequestHandler, type Response } from 'express';
import type { Db } from 'mongodb';
import { z } from 'zod';
import { environmentMode } from '../../config/environment.js';
import type { StudioCollections } from '../../database/database.js';
import {
  websiteAccess,
  websiteActor,
  websiteWriteActor,
} from './authorization.js';
import { websiteEditorReads } from './editorReads.js';
import { submission } from './commands.js';
import { approvedRoute, kinds, revision, uuid } from './content.js';
import {
  digest,
  localArtifact,
  presentEntry,
  WebsiteError,
} from './publication.js';
import type { PublicationVerifier } from './publication.js';
import { websiteRepository } from './repository.js';
import type { Release } from './storage.js';

const pages = z.strictObject({
  after: uuid.optional(),
  kind: kinds.optional(),
  limit: z.coerce.number().int().min(1).max(10).default(10),
});
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const input = schema.safeParse(value);
  if (!input.success)
    throw new WebsiteError(
      422,
      'INVALID_INPUT',
      'Check the submitted fields.',
      {
        issues: input.error.issues.map(({ path, message }) => ({
          path,
          message,
        })),
      },
    );
  return input.data;
};
function presentRelease(release: Release) {
  return {
    id: release._id,
    checksum: release.checksum,
    previous: release.previous,
    routeCount: release.routeCount,
    contentCount: release.contentCount,
    activatedAt: release.activatedAt,
    publication: 'local-simulation' as const,
  };
}
function cache(res: Response, value: object) {
  const etag = '"' + digest(value) + '"';
  res.set('ETag', etag).set('Cache-Control', 'public, no-cache');
  const validators = res.req.get('If-None-Match')?.split(',') ?? [];
  if (
    validators.some((validator) => {
      const candidate = validator.trim().replace(/^W\//, '');
      return candidate === '*' || candidate === etag;
    })
  ) {
    res.status(304).end();
    return;
  }
  res.json(value);
}
const errors: import('express').ErrorRequestHandler = (
  error,
  _req,
  res,
  next,
) => {
  if (error instanceof WebsiteError) {
    res
      .set('Cache-Control', 'no-store')
      .status(error.status)
      .json({ code: error.code, message: error.message, ...error.details });
    return;
  }
  next(error);
};

export function websiteRoutes(
  db: Db,
  studio: StudioCollections,
  requireSession: RequestHandler,
  studioOrigin?: string,
  verifier?: PublicationVerifier & { publisher?: Source },
) {
  const repo = websiteRepository(db, studio, verifier);
  const staff = Router();
  const publicRoutes = Router();
  staff.use(
    (_req, res, next) => {
      res.set('Cache-Control', 'private, no-store');
      next();
    },
    requireSession,
    (_req, res, next) => {
      websiteAccess(websiteActor(res), 'view');
      next();
    },
  );
  if (verifier?.publisher && studioOrigin)
    staff.use(
      '/publishing',
      publishingRoutes(db, studio, studioOrigin, verifier.publisher),
    );
  staff.use(websiteEditorReads(repo));
  staff.get('/seo/business', async (_req, res) => {
    websiteAccess(websiteActor(res), 'owner');
    const source = await publicBusinessContact(studio.workspaceData);
    res.json(
      Object.fromEntries(
        Object.entries(source).filter(([key]) =>
          [
            'name',
            'description',
            'address',
            'socials',
            'email',
            'calling',
            'socialImage',
            'serviceLocations',
            'locality',
          ].includes(key),
        ),
      ),
    );
  });
  staff.get('/seo', async (req, res) => {
    websiteAccess(websiteActor(res), 'owner');
    const { source, offset, q } = parse(
      z.strictObject({
        source: z.enum(['draft', 'active']).default('draft'),
        offset: z.coerce.number().int().min(0).max(4000).default(0),
        q: z.string().trim().max(160).default(''),
      }),
      req.query,
    );
    res.json(
      await seoInventory(db, source === 'active', offset, q.toLowerCase()),
    );
  });
  staff.get('/content', async (req, res) => {
    const { after, limit, kind } = parse(pages, req.query);
    const actor = websiteActor(res);
    websiteAccess(actor, 'drafts', kind);
    // Delegated callers specify the licensed content family before any row leaves Mongo.
    if (actor.role !== 'owner' && !kind)
      throw new WebsiteError(
        422,
        'CONTENT_KIND_REQUIRED',
        'Select an authorized content type.',
      );
    const rows = await repo.heads
      .find({ ...(kind && { kind }), ...(after && { _id: { $gt: after } }) })
      .sort({ _id: 1 })
      .limit(limit + 1)
      .toArray();
    res.json({
      items: rows.slice(0, limit),
      next: rows.length > limit ? rows[limit - 1]._id : null,
    });
  });
  staff.get(
    ['/content/:id', '/content/:id/preview', '/content/:id/history'],
    async (req, res) => {
      const id = parse(uuid, req.params.id);
      const head = await repo.heads.findOne({ _id: id });
      if (!head)
        throw new WebsiteError(404, 'CMS_NOT_FOUND', 'Content was not found.');
      websiteAccess(
        websiteActor(res),
        req.path.endsWith('/preview') ? 'preview' : 'drafts',
        head.kind,
      );
      if (req.path.endsWith('/history')) {
        const { before } = parse(
          z.strictObject({
            before: z.coerce.number().int().positive().optional(),
          }),
          req.query,
        );
        const items = await repo.revisions
          .find(
            { contentId: id, ...(before && { revision: { $lt: before } }) },
            {
              projection: { _id: 0, body: 0 },
            },
          )
          .sort({ revision: -1 })
          .limit(21)
          .toArray();
        res.json({
          items: items.slice(0, 20),
          next: items.length > 20 ? items[19].revision : null,
        });
        return;
      }
      const { at } = parse(
        z.strictObject({ at: z.coerce.number().pipe(revision).optional() }),
        req.query,
      );
      const selected = await repo.revisions.findOne(
        { contentId: id, revision: at ?? head.revision },
        { projection: { _id: 0 } },
      );
      if (!selected)
        throw new WebsiteError(404, 'CMS_NOT_FOUND', 'Revision was not found.');
      const state = await repo.current();
      const published = state?.active
        ? await repo.entries.findOne({ releaseId: state.active, contentId: id })
        : null;
      res.json({
        head,
        fixedUrl: protectedPath(pathFor(head.kind, head.slug)),
        selected,
        publishedRevision: published?.revision ?? null,
        published: published ? presentEntry(published) : null,
      });
    },
  );
  staff.get('/releases/:id', async (req, res) => {
    websiteAccess(websiteActor(res), 'owner');
    const release = await repo.releases.findOne({
      _id: parse(uuid, req.params.id),
    });
    if (!release)
      throw new WebsiteError(
        404,
        'RELEASE_NOT_FOUND',
        'Release was not found.',
      );
    const { after, limit, kind } = parse(pages, req.query);
    const rows = await repo.entries
      .find({
        releaseId: release._id,
        ...(kind && { kind }),
        ...(after && { contentId: { $gt: after } }),
      })
      .sort({ contentId: 1 })
      .limit(limit + 1)
      .toArray();
    res.json({
      release,
      items: rows.slice(0, limit).map(presentEntry),
      next: rows.length > limit ? rows[limit - 1].contentId : null,
    });
  });
  staff.get('/releases/:id/local-artifact', async (req, res) => {
    websiteAccess(websiteActor(res), 'owner');
    if (environmentMode() === 'production')
      throw new WebsiteError(
        403,
        'LOCAL_ONLY',
        'Local publication simulation is disabled.',
      );
    const release = await repo.releases.findOne({
      _id: parse(uuid, req.params.id),
    });
    if (!release)
      throw new WebsiteError(
        404,
        'RELEASE_NOT_FOUND',
        'Release was not found.',
      );
    // Report only receipt and head metadata. Manifest content is available via the paginated release endpoint.
    const artifact = localArtifact(await repo.releaseRows(release._id));
    res.json({
      release: release._id,
      checksum: artifact.checksum,
      artifact: digest(artifact),
      routes: artifact.routes.length,
    });
  });
  staff.post('/commands', async (req, res) => {
    if (!studioOrigin || req.get('Origin') !== studioOrigin)
      throw new WebsiteError(
        403,
        'CMS_ORIGIN',
        'Open Studio to change website content.',
      );
    const { requestId, command } = parse(submission, req.body);
    if (
      command.action === 'activate-local' &&
      (verifier?.publisher ||
        environmentMode() === 'production' ||
        !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
          req.socket.remoteAddress ?? '',
        ))
    )
      throw new WebsiteError(
        403,
        'LOCAL_ONLY',
        'Local publication simulation is disabled.',
      );
    const result = await repo.mutate(requestId, command, (session) =>
      websiteWriteActor(studio, res, session),
    );
    if ('rejectedPublication' in result) {
      const fault = result.rejectedPublication as {
        status: number;
        code: string;
        message: string;
        details?: object;
      };
      throw new WebsiteError(
        fault.status,
        fault.code,
        fault.message,
        fault.details,
      );
    }
    res.json(result);
  });

  publicRoutes.get(
    ['/release', '/page', '/shell', '/collection'],
    async (req, res) => {
      // A restored local fixture must never advertise its simulated release on production.
      const state =
        environmentMode() === 'production' ? null : await repo.current();
      const lid = state?.active;
      if (!lid) {
        res
          .set('Cache-Control', 'no-store')
          .status(404)
          .json({ code: 'NO_PUBLIC_RELEASE' });
        return;
      }
      const release = await repo.releases.findOne({
        _id: lid,
        status: 'activated-local',
      });
      if (!release)
        throw new WebsiteError(
          503,
          'RELEASE_UNAVAILABLE',
          'The publication is temporarily unavailable.',
        );
      if (req.path === '/release') {
        cache(res, presentRelease(release));
        return;
      }
      if (req.path === '/page') {
        const { path, release: expected } = parse(
          z.strictObject({
            path: z.string().max(120).refine(approvedRoute),
            release: uuid.optional(),
          }),
          req.query,
        );
        checkRelease(expected, lid);
        const row = await repo.entries.findOne({ releaseId: lid, path });
        if (!row)
          throw new WebsiteError(
            404,
            'CMS_NOT_FOUND',
            'Published page was not found.',
          );
        cache(res, { release: lid, page: presentEntry(row) });
        return;
      }
      if (req.path === '/shell') {
        const { release: expected } = parse(
          z.strictObject({ release: uuid.optional() }),
          req.query,
        );
        checkRelease(expected, lid);
        const entries = await repo.entries
          .find({ releaseId: lid, kind: { $in: ['navigation', 'footer'] } })
          .limit(2)
          .toArray();
        const nav = entries.find(({ kind }) => kind === 'navigation');
        const footer = entries.find(({ kind }) => kind === 'footer');
        cache(res, {
          release: lid,
          navigation: nav ? presentEntry(nav) : null,
          footer: footer ? presentEntry(footer) : null,
        });
        return;
      }
      const {
        after,
        limit,
        kind,
        release: expected,
      } = parse(
        pages.extend({ kind: kinds, release: uuid.optional() }),
        req.query,
      );
      checkRelease(expected, lid);
      const rows = await repo.entries
        .find({
          releaseId: lid,
          kind,
          ...(after && { contentId: { $gt: after } }),
        })
        .sort({ contentId: 1 })
        .limit(limit + 1)
        .toArray();
      cache(res, {
        release: lid,
        items: rows.slice(0, limit).map(presentEntry),
        next: rows.length > limit ? rows[limit - 1].contentId : null,
      });
    },
  );
  publicRoutes.use(errors);
  staff.use(errors);
  return { staff, publicRoutes };
}

function checkRelease(expected: string | undefined, current: string) {
  if (expected && expected !== current)
    throw new WebsiteError(
      409,
      'RELEASE_CHANGED',
      'Read the current release and retry.',
      { current },
    );
}
