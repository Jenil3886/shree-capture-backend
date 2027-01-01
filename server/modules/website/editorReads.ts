import { Router } from 'express';
import type { Document } from 'mongodb';
import { z } from 'zod';
import { initialPhotos } from '../../database/seed/seedData.js';
import { environmentMode } from '../../config/environment.js';
import { websiteAccess, websiteActor } from './authorization.js';
import {
  eligibleSlug,
  kinds,
  pathFor,
  publishable,
  publicBody,
  requiredSystem,
  uuid,
  type Kind,
} from './content.js';
import { WebsiteError } from './publication.js';
import type { websiteRepository } from './repository.js';
import type { ContentHead } from './storage.js';

const statuses = z.enum(['changed', 'verified', 'unpublished', 'archived']);
const group = z.enum(['pages', 'portfolio', 'services', 'stories']);
const families = {
  pages: [
    'home',
    'about',
    'enquiry',
    'packages',
    'page',
    'navigation',
    'footer',
  ],
  portfolio: ['portfolio', 'category', 'gallery'],
  services: ['service'],
  stories: ['story'],
} satisfies Record<string, Kind[]>;
type Repo = ReturnType<typeof websiteRepository>;
type Row = ContentHead & {
  publishedRevision: number | null;
  editorialState: z.infer<typeof statuses>;
};
const rowsQuery = z.strictObject({
  group: group.optional(),
  kind: kinds.optional(),
  q: z.string().trim().max(100).optional(),
  state: statuses.optional(),
  after: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(10).default(10),
});
const regex = (value: string) =>
  new RegExp(value.replace(/[.*+?^{}${}()|[\]\\]/g, '\\$&'), 'i');

function publicRow(row: Row) {
  return {
    ...row,
    path: pathFor(row.kind, row.slug),
    protected:
      requiredSystem(row.kind) || pathFor(row.kind, row.slug) === '/stories',
  };
}
function mergePublished(repo: Repo, releaseId: string | null): Document[] {
  if (!releaseId) return [{ $set: { publishedRevision: null } }, state()];
  return [
    {
      $lookup: {
        from: repo.entries.collectionName,
        localField: '_id',
        foreignField: 'contentId',
        pipeline: [
          { $match: { releaseId } },
          { $project: { _id: 0, revision: 1 } },
        ],
        as: 'matchedRelease',
      },
    },
    {
      $set: {
        publishedRevision: {
          $ifNull: [{ $first: '$matchedRelease.revision' }, null],
        },
      },
    },
    { $unset: 'matchedRelease' },
    state(),
  ];
}
function state(): Document {
  return {
    $set: {
      editorialState: {
        $switch: {
          branches: [
            { case: { $eq: ['$status', 'archived'] }, then: 'archived' },
            { case: { $eq: ['$status', 'unpublished'] }, then: 'unpublished' },
            {
              case: { $eq: ['$revision', '$publishedRevision'] },
              then: 'verified',
            },
          ],
          default: 'changed',
        },
      },
    },
  };
}
function allowedFamilies(
  actor: ReturnType<typeof websiteActor>,
  selected: Kind[],
) {
  return selected.filter((kind) => {
    try {
      websiteAccess(actor, 'drafts', kind);
      return true;
    } catch (error) {
      if (error instanceof WebsiteError && error.status === 403) return false;
      throw error;
    }
  });
}

export function websiteEditorReads(repo: Repo) {
  const router = Router();
  router.get('/editor/list', async (req, res) => {
    const query = rowsQuery.safeParse(req.query);
    if (!query.success)
      throw new WebsiteError(
        422,
        'INVALID_FILTER',
        'Check the website list filters.',
      );
    const { kind, group: area, q, after, limit, state: status } = query.data;
    const actor = websiteActor(res);
    if (kind) websiteAccess(actor, 'drafts', kind);
    const allowed = allowedFamilies(
      actor,
      kind ? [kind] : area ? families[area] : kinds.options,
    );
    const current = await repo.current();
    const lookup = mergePublished(repo, current?.active ?? null);
    const rows = await repo.heads
      .aggregate<Row>([
        {
          $match: {
            kind: { $in: allowed },
            ...(after && { _id: { $gt: after } }),
            ...(q && { $or: [{ name: regex(q) }, { slug: regex(q) }] }),
          },
        },
        { $sort: { _id: 1 } },
        ...(!status
          ? [{ $limit: limit + 1 }, ...lookup]
          : [
              ...lookup,
              { $match: { editorialState: status } },
              { $limit: limit + 1 },
            ]),
      ])
      .toArray();
    res.json({
      items: rows.slice(0, limit).map(publicRow),
      next: rows.length > limit ? rows[limit - 1]._id : null,
    });
  });
  router.get('/editor/overview', async (_req, res) => {
    const actor = websiteActor(res);
    const allowed = allowedFamilies(actor, kinds.options);
    const current = await repo.current();
    const [counts, recent, system, releases] = await Promise.all([
      repo.heads
        .aggregate<{ _id: string; total: number; pages: number }>([
          { $match: { kind: { $in: allowed } } },
          ...mergePublished(repo, current?.active ?? null),
          {
            $group: {
              _id: '$editorialState',
              total: { $sum: 1 },
              pages: {
                $sum: {
                  $cond: [{ $in: ['$kind', ['navigation', 'footer']] }, 0, 1],
                },
              },
            },
          },
        ])
        .toArray(),
      repo.heads
        .find({ kind: { $in: allowed } })
        .sort({ updatedAt: -1, _id: -1 })
        .limit(6)
        .toArray(),
      repo.heads
        .find({ kind: { $in: allowed.filter(requiredSystem) } })
        .limit(8)
        .toArray(),
      actor.role === 'owner'
        ? repo.releases
            .find({}, { projection: { createdBy: 0, epoch: 0 } })
            .sort({ createdAt: -1, _id: -1 })
            .limit(12)
            .toArray()
        : [],
    ]);
    const activeRelease =
      actor.role === 'owner' && current?.active
        ? await repo.releases.findOne(
            { _id: current.active },
            { projection: { createdBy: 0, epoch: 0 } },
          )
        : null;
    const editable = recent.filter(({ status }) => status === 'draft');
    const revisions = editable.length
      ? await repo.revisions
          .find(
            {
              $or: editable.map(({ _id, revision }) => ({
                contentId: _id,
                revision,
              })),
            },
            { projection: { _id: 0, contentId: 1, body: 1 } },
          )
          .toArray()
      : [];
    const bodies = new Map(
      revisions.map(({ contentId, body }) => [contentId, body]),
    );
    const issues = editable.flatMap(({ _id, kind, name }) => {
      const body = bodies.get(_id);
      return body && publishable(kind, publicBody(body))
        ? []
        : [{ id: _id, name }];
    });
    res.json({
      counts: Object.fromEntries(counts.map(({ _id, total }) => [_id, total])),
      managedPages: counts
        .filter(({ _id }) => _id !== 'archived')
        .reduce((sum, { pages }) => sum + pages, 0),
      issues,
      recent: recent.map(({ _id, kind, slug, name, updatedAt }) => ({
        _id,
        kind,
        slug,
        name,
        updatedAt,
      })),
      system: system.map(({ _id, kind, slug, name }) => ({
        _id,
        kind,
        slug,
        name,
      })),
      activeRelease,
      releases,
      canPrepareRelease: actor.role === 'owner',
      localSimulation:
        actor.role === 'owner' && environmentMode() !== 'production',
    });
  });
  router.get('/editor/media', async (_req, res) => {
    if (!allowedFamilies(websiteActor(res), kinds.options).length)
      throw new WebsiteError(
        403,
        'CMS_FORBIDDEN',
        'Website draft access required.',
      );
    const images = await repo.brands
      .find(
        { public: true, lifecycle: 'retained' },
        { projection: { _id: 1, filename: 1 } },
      )
      .sort({ _id: 1 })
      .limit(100)
      .toArray();
    res.json([
      ...initialPhotos
        .filter(({ src }) =>
          /^\/images\/[a-z0-9/_-]+\.(?:jpg|jpeg|png|webp|avif)$/i.test(src),
        )
        .map(({ id, src, alt }) => ({
          source: 'placement',
          id,
          url: src,
          label: alt || id,
        })),
      ...images.map(({ _id, filename }) => ({
        source: 'branding',
        id: _id,
        url: '/api/branding/assets/' + _id,
        label: filename,
      })),
    ]);
  });
  router.get('/editor/import-conflicts', async (req, res) => {
    websiteAccess(websiteActor(res), 'owner');
    const keys = z.string().max(2800).safeParse(req.query.keys);
    if (!keys.success)
      throw new WebsiteError(
        422,
        'INVALID_FILTER',
        'Choose an import inventory.',
      );
    const entries = keys.data.split(',').map((key) => key.split(':'));
    if (
      entries.length > 100 ||
      entries.some(
        ([kind, slug, ...rest]) =>
          !kinds.safeParse(kind).success ||
          !slug ||
          rest.length ||
          !eligibleSlug(kind as Kind, slug) ||
          !/^[a-z0-9-]{1,80}$/.test(slug),
      )
    )
      throw new WebsiteError(
        422,
        'INVALID_FILTER',
        'Choose valid inventory records.',
      );
    const conflicts = await repo.heads
      .find(
        { $or: entries.map(([kind, slug]) => ({ kind: kind as Kind, slug })) },
        { projection: { _id: 1, kind: 1, slug: 1, name: 1, revision: 1 } },
      )
      .limit(100)
      .toArray();
    res.json(conflicts);
  });
  return router;
}
