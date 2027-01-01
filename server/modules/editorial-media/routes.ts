import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import multer from 'multer';
import { MongoServerError, type ClientSession, type Db } from 'mongodb';
import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';
import { environmentMode } from '../../config/environment.js';
import { verifyCustomWrite } from '../iam/iamRoles.js';
import { customGrant, type CustomAccess } from '../iam/permissionGrants.js';
import {
  mediaStore,
  mediaId,
  formats,
  composition,
  full,
  description,
  collectionInput,
  expected,
  type Version,
  type Photograph,
} from './model.js';
import {
  inspectImage,
  renderImage,
  checksum,
  maxBytes,
  maxPixels,
} from './processImage.js';
import { WebsiteError } from '../website/publication.js';

const multipart = multer({
  limits: { fileSize: maxBytes, files: 1, fields: 0, parts: 2 },
}).single('image');
const block = 4 * 1024 * 1024;
let processing = false;
const parse = <T>(schema: z.ZodType<T>, input: unknown) => {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new WebsiteError(
      422,
      'MEDIA_INPUT',
      result.error.issues[0]?.message ?? 'Check the submitted fields.',
    );
  return result.data;
};
const missing = () =>
  new WebsiteError(404, 'MEDIA_NOT_FOUND', 'The photograph is unavailable.');
const conflict = () =>
  new WebsiteError(
    409,
    'MEDIA_CONFLICT',
    'The photograph changed. Reload and review the latest version.',
  );
type Action =
  'view' | 'upload' | 'metadata' | 'collections' | 'crop' | 'replace' | 'owner';
type Actor = { role: string; email: string; access?: CustomAccess };
function permits(actor: Actor | undefined, action: Action) {
  if (actor?.role === 'owner') return true;
  if (!actor || action === 'owner') return false;
  const grant = customGrant(actor, 'editorial-media');
  return (
    grant?.scope === 'all' && (action === 'view' || grant[action] === true)
  );
}
function authorize(actor: Actor | undefined, action: Action) {
  if (!permits(actor, action))
    throw new WebsiteError(
      403,
      'MEDIA_FORBIDDEN',
      'You do not have access to this media action.',
    );
}
const actor = (res: Response): Actor => res.locals.workspaceActor;
function editorPreview(actor: Actor) {
  return (
    permits(actor, 'view') || customGrant(actor, 'website')?.drafts === true
  );
}
function busy() {
  return new WebsiteError(
    503,
    'MEDIA_BUSY',
    'One photograph is processing. Retry this photograph shortly.',
  );
}
const bodyBytes = (value: Buffer) =>
  Buffer.isBuffer(value)
    ? value
    : Buffer.from((value as unknown as { buffer: Uint8Array }).buffer);
const escaped = (text: string) =>
  new RegExp(text.replace(/[.*+?^{}${}()|[\]\\]/g, '\\$&'), 'i');

export function editorialRoutes(
  db: Db,
  studio: StudioCollections,
  requireSession: RequestHandler,
  origin?: string,
) {
  const c = mediaStore(db);
  const staff = Router(),
    publicRoutes = Router();
  const drafts = db.collection('websiteRevisions'),
    releases = db.collection('websiteReleaseEntries');
  const active = db.collection<{
    _id: string;
    epoch: number;
    active: string | null;
  }>('websiteState');
  staff.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  }, requireSession);
  staff.use((req, res, next) => {
    if (
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      (!origin || req.get('Origin') !== origin)
    )
      throw new WebsiteError(
        403,
        'MEDIA_ORIGIN',
        'Open Studio to change media.',
      );
    if (
      req.path === '/catalogue' ||
      req.path.startsWith('/catalogue/') ||
      (req.path === '/collections' &&
        req.method === 'GET' &&
        req.query.picker === '1') ||
      req.path.startsWith('/preview/')
    ) {
      if (!editorPreview(actor(res))) authorize(actor(res), 'view');
    } else authorize(actor(res), 'view');
    next();
  });
  function write<T>(
    res: Response,
    action: Action,
    work: (session: ClientSession, who: Actor) => Promise<T>,
  ) {
    return db.client.withSession((session) =>
      session.withTransaction(async () => {
        const current = actor(res);
        const who =
          current.role === 'custom'
            ? await verifyCustomWrite(
                studio,
                session,
                res.locals as Parameters<typeof verifyCustomWrite>[2],
              )
            : current;
        authorize(who, action);
        if (current.role === 'owner') {
          const live = await studio.workspaceSessions.findOne(
            {
              _id: res.locals.currentSessionId,
              email: current.email,
              accountRevision: res.locals.accountRevision,
              replacedAt: { $exists: false },
              expiresAt: { $gt: new Date() },
            },
            { session, projection: { _id: 1 } },
          );
          const account =
            live &&
            (await studio.users.findOne(
              {
                _id: current.email,
                role: 'owner',
                revision: res.locals.accountRevision,
                status: { $nin: ['suspended', 'deactivated'] },
              },
              { session, projection: { _id: 1 } },
            ));
          if (!account)
            throw new WebsiteError(
              403,
              'MEDIA_FORBIDDEN',
              'Your Studio access changed.',
            );
        }
        return work(session, who);
      }),
    );
  }
  const audit = (
    session: ClientSession,
    who: Actor,
    action: string,
    target: string,
  ) =>
    studio.workspaceAudit.insertOne(
      {
        actor: who.email,
        action: 'website.media.' + action,
        target,
        category: 'business',
        timestamp: new Date(),
        result: 'success',
      },
      { session },
    );
  const versionView = (version: Version) => ({
    id: version._id,
    createdAt: version.createdAt,
    label: version.label,
    composition: version.composition,
    width: version.inputWidth,
    height: version.inputHeight,
    originalBytes: version.originalBytes,
    published: Boolean(version.public),
    variants: version.variants,
    preview: '/workspace/editorial-media/preview/' + version._id + '/source',
    thumbnail: '/workspace/editorial-media/preview/' + version._id + '/thumb',
  });
  async function usage(id: string) {
    const filter = { editorialMediaIds: id };
    const state = await active.findOne(
      { _id: 'website' },
      { projection: { active: 1 } },
    );
    const [revisionCount, releaseCount, latestDrafts, latestReleases] =
      await Promise.all([
        drafts.countDocuments(filter),
        releases.countDocuments(filter),
        drafts
          .find(filter, { projection: { contentId: 1, revision: 1, _id: 0 } })
          .sort({ _id: -1 })
          .limit(20)
          .toArray(),
        releases
          .find(filter, {
            projection: { contentId: 1, releaseId: 1, path: 1, _id: 0 },
          })
          .sort({ _id: -1 })
          .limit(20)
          .toArray(),
      ]);
    return {
      revisionCount,
      releaseCount,
      latestDrafts,
      latestReleases,
      activeRelease: state?.active ?? null,
    };
  }
  const listQuery = z.strictObject({
    q: z.string().trim().max(100).default(''),
    view: z.enum(['all', 'recent', 'unused', 'archived']).default('all'),
    collection: mediaId.optional(),
    sort: z.enum(['newest', 'oldest']).default('newest'),
    after: mediaId.optional(),
    limit: z.coerce.number().int().min(1).max(36).default(24),
  });
  staff.get(['/catalogue', '/photos'], async (req, res) => {
    const query = parse(listQuery, req.query);
    const picker = req.path === '/catalogue';
    const dir = query.sort === 'newest' ? -1 : 1;
    const anchor = query.after
      ? await c.photos.findOne(
          { _id: query.after },
          { projection: { createdAt: 1 } },
        )
      : null;
    if (query.after && !anchor) throw missing();
    const rows = await c.photos
      .aggregate<Photograph & { useCount?: number }>([
        {
          $match: {
            status:
              !picker && query.view === 'archived'
                ? { $in: ['archived', 'withdrawn'] }
                : 'active',
            ...(query.collection && { collections: query.collection }),
            ...(query.view === 'recent' &&
              !picker && {
                createdAt: { $gte: new Date(Date.now() - 30 * 86400000) },
              }),
            ...((query.q || anchor) && {
              $and: [
                ...(query.q
                  ? [
                      {
                        $or: [
                          { title: escaped(query.q) },
                          { filename: escaped(query.q) },
                        ],
                      },
                    ]
                  : []),
                ...(anchor
                  ? [
                      {
                        $or: [
                          {
                            createdAt: {
                              [dir === 1 ? '$gt' : '$lt']: anchor.createdAt,
                            },
                          },
                          {
                            createdAt: anchor.createdAt,
                            _id: { [dir === 1 ? '$gt' : '$lt']: anchor._id },
                          },
                        ],
                      },
                    ]
                  : []),
              ],
            }),
          },
        },
        { $sort: { createdAt: dir, _id: dir } },
        ...(!picker && query.view === 'unused'
          ? [
              {
                $lookup: {
                  from: drafts.collectionName,
                  localField: '_id',
                  foreignField: 'editorialMediaIds',
                  pipeline: [{ $limit: 1 }],
                  as: 'draftUses',
                },
              },
              { $match: { draftUses: { $eq: [] } } },
              { $unset: 'draftUses' },
            ]
          : []),
        { $limit: query.limit + 1 },
      ])
      .toArray();
    const items = rows.slice(0, query.limit);
    const versions = await c.versions
      .find({ _id: { $in: items.map(({ current }) => current) } })
      .toArray();
    const index = new Map(versions.map((row) => [row._id, row]));
    res.json({
      items: items.map(
        ({
          _id,
          title,
          alt,
          caption,
          credit,
          decorative,
          revision,
          status,
          collections,
          filename,
          createdAt,
          current,
        }) => {
          const version = index.get(current);
          const common = {
            id: _id,
            title,
            alt,
            caption,
            decorative,
            version: version && versionView(version),
          };
          return picker
            ? common
            : {
                ...common,
                credit,
                revision,
                status,
                collections,
                filename,
                createdAt,
              };
        },
      ),
      next: rows.length > query.limit ? items.at(-1)?._id : null,
    });
  });
  staff.get('/catalogue/:id/versions', async (req, res) => {
    const id = parse(mediaId, req.params.id);
    if (
      !(await c.photos.findOne(
        { _id: id, status: 'active' },
        { projection: { _id: 1 } },
      ))
    )
      throw missing();
    const versions = await c.versions
      .find({ mediaId: id })
      .sort({ createdAt: -1, _id: -1 })
      .limit(30)
      .toArray();
    res.json(versions.map(versionView));
  });
  staff.get('/storage', async (_req, res) => {
    const [originals, optimized, photos] = await Promise.all([
      c.versions
        .aggregate<{ bytes: number }>([
          { $match: { label: 'upload' } },
          { $group: { _id: null, bytes: { $sum: '$originalBytes' } } },
        ])
        .next(),
      c.versions
        .aggregate<{ bytes: number }>([
          {
            $project: {
              bytes: { $add: ['$preview.bytes', { $sum: '$variants.bytes' }] },
            },
          },
          { $group: { _id: null, bytes: { $sum: '$bytes' } } },
        ])
        .next(),
      c.photos
        .aggregate<{ _id: string; count: number }>([
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ])
        .toArray(),
    ]);
    res.json({
      originalBytes: originals?.bytes ?? 0,
      optimizedBytes: optimized?.bytes ?? 0,
      photos: Object.fromEntries(photos.map(({ _id, count }) => [_id, count])),
      maxBytes,
      maxPixels,
    });
  });
  staff.get('/photos/:id', async (req, res) => {
    const id = parse(mediaId, req.params.id);
    const head = await c.photos.findOne({ _id: id });
    if (!head) throw missing();
    const versions = await c.versions
      .find({ mediaId: id })
      .sort({ createdAt: -1, _id: -1 })
      .limit(60)
      .toArray();
    res.json({
      photo: head,
      versions: versions.map(versionView),
      usage: await usage(id),
    });
  });
  staff.get('/collections', async (req, res) => {
    const picker = req.query.picker === '1';
    if (picker && !editorPreview(actor(res))) authorize(actor(res), 'view');
    res.json(
      await c.albums
        .find(picker ? { archived: false } : {})
        .sort({ order: 1, title: 1 })
        .limit(200)
        .toArray(),
    );
  });
  staff.post('/collections', async (req, res) => {
    const input = parse(
      z.strictObject({
        id: mediaId.optional(),
        revision: expected.optional(),
        data: collectionInput,
      }),
      req.body,
    );
    const id = input.id ?? randomUUID();
    const result = await write(res, 'collections', async (session, who) => {
      if (
        input.data.cover &&
        !(await c.photos.findOne(
          { _id: input.data.cover, status: 'active' },
          { session, projection: { _id: 1 } },
        ))
      )
        throw missing();
      const next = {
        _id: id,
        ...input.data,
        revision: (input.revision ?? 0) + 1,
      };
      if (input.id) {
        const saved = await c.albums.replaceOne(
          { _id: id, revision: input.revision },
          next,
          { session },
        );
        if (!saved.matchedCount) throw conflict();
      } else {
        if ((await c.albums.countDocuments({}, { session, limit: 200 })) >= 200)
          throw new WebsiteError(
            422,
            'COLLECTION_LIMIT',
            'Use an existing collection.',
          );
        await c.albums.insertOne(next, { session });
      }
      await audit(session, who, 'collection', id);
      return next;
    });
    res.json(result);
  });
  staff.post('/bulk', async (req, res) => {
    const input = parse(
      z.strictObject({
        ids: z.array(mediaId).min(1).max(50),
        action: z.enum(['add', 'remove', 'archive']),
        collection: mediaId.optional(),
      }),
      req.body,
    );
    await write(
      res,
      input.action === 'archive' ? 'owner' : 'collections',
      async (session, who) => {
        if (input.action === 'archive') {
          await active.updateOne(
            { _id: 'website' },
            { $inc: { epoch: 1 }, $setOnInsert: { active: null } },
            { session, upsert: true },
          );
          await c.photos.updateMany(
            { _id: { $in: input.ids }, status: 'active' },
            {
              $set: { status: 'archived', updatedAt: new Date() },
              $inc: { revision: 1 },
            },
            { session },
          );
        } else {
          if (
            !input.collection ||
            !(await c.albums.findOne(
              { _id: input.collection, archived: false },
              { session, projection: { _id: 1 } },
            ))
          )
            throw missing();
          const filter = { _id: { $in: input.ids }, status: 'active' as const };
          const update =
            input.action === 'add'
              ? { $addToSet: { collections: input.collection } }
              : { $pull: { collections: input.collection } };
          await c.photos.updateMany(
            filter,
            {
              ...update,
              $inc: { revision: 1 },
              $set: { updatedAt: new Date() },
            },
            { session },
          );
        }
        await audit(session, who, input.action, input.ids.join(','));
      },
    );
    res.json({ ok: true });
  });
  staff.post('/photos/:id/change', async (req, res) => {
    const id = parse(mediaId, req.params.id);
    const input = parse(
      z.discriminatedUnion('action', [
        z.strictObject({
          action: z.literal('metadata'),
          revision: expected,
          data: description,
        }),
        z.strictObject({
          action: z.literal('restore-version'),
          revision: expected,
          version: mediaId,
        }),
        z.strictObject({
          action: z.enum(['archive', 'restore', 'withdraw']),
          revision: expected,
        }),
      ]),
      req.body,
    );
    const result = await write(
      res,
      input.action === 'metadata' ? 'metadata' : 'owner',
      async (session, who) => {
        const head = await c.photos.findOne({ _id: id }, { session });
        if (!head) throw missing();
        if (head.status === 'withdrawn' || head.revision !== input.revision)
          throw conflict();
        const patch: Partial<Photograph> = { updatedAt: new Date() };
        if (input.action === 'metadata') Object.assign(patch, input.data);
        else if (input.action === 'restore-version') {
          if (
            !(await c.versions.findOne(
              { _id: input.version, mediaId: id, label: 'upload' },
              { session, projection: { _id: 1 } },
            ))
          )
            throw missing();
          patch.current = input.version;
        } else
          patch.status =
            input.action === 'archive'
              ? 'archived'
              : input.action === 'restore'
                ? 'active'
                : 'withdrawn';
        if (input.action === 'withdraw' || input.action === 'archive')
          await active.updateOne(
            { _id: 'website' },
            { $inc: { epoch: 1 }, $setOnInsert: { active: null } },
            { session, upsert: true },
          );
        await c.photos.updateOne(
          { _id: id, revision: input.revision },
          { $set: patch, $inc: { revision: 1 } },
          { session },
        );
        await audit(session, who, input.action, id);
        return { id, revision: input.revision + 1 };
      },
    );
    res.json(result);
  });

  function gate(
    action: Action | ((req: import('express').Request) => Action),
  ): RequestHandler {
    return (req, res, next) => {
      authorize(
        actor(res),
        typeof action === 'function' ? action(req) : action,
      );
      if (processing) throw busy();
      processing = true;
      // Parsing errors release through the router error handler, successful work
      // releases in the processing handler after native decoding is finished.
      res.locals.editorialProcessing = true;
      req.once('aborted', () => {
        if (!res.locals.editorialDecoding) release(res);
      });
      res.once('close', () => {
        if (!res.locals.editorialDecoding) release(res);
      });
      next();
    };
  }
  function release(res: Response) {
    if (res.locals.editorialProcessing) {
      processing = false;
      res.locals.editorialProcessing = false;
    }
  }
  staff.post('/uploads', gate('upload'), multipart, async (req, res) => {
    res.locals.editorialDecoding = true;
    try {
      if (!req.file)
        throw new WebsiteError(400, 'NO_IMAGE', 'Choose a photograph.');
      const replace =
        typeof req.query.replace === 'string'
          ? parse(mediaId, req.query.replace)
          : undefined;
      const revision = replace
        ? parse(z.coerce.number().pipe(expected), req.query.revision)
        : undefined;
      if (replace) authorize(actor(res), 'replace');
      const original = req.file.buffer;
      const hash = checksum(original);
      const duplicate = await c.originals.findOne({ _id: hash });
      if (duplicate)
        throw new WebsiteError(
          409,
          'DUPLICATE_IMAGE',
          'An identical original is already in the library.',
        );
      let info;
      try {
        info = await inspectImage(original, req.file.mimetype);
      } catch {
        throw new WebsiteError(
          422,
          'INVALID_IMAGE',
          'Choose a valid JPEG, PNG, WebP or AVIF within the size and pixel limits.',
        );
      }
      const generated = await renderImage(original, info);
      if (res.destroyed || req.aborted) return;
      const id = replace ?? randomUUID(),
        vid = randomUUID();
      const filename =
        req.file.originalname
          .replace(/[^\p{L}\p{N} ._()-]/gu, '')
          .slice(0, 120) || 'Photograph';
      await write(res, replace ? 'replace' : 'upload', async (session, who) => {
        if (replace) {
          const current = await c.photos.updateOne(
            { _id: id, revision, status: 'active' },
            {
              $set: { current: vid, filename, updatedAt: new Date() },
              $inc: { revision: 1 },
            },
            { session },
          );
          if (!current.matchedCount) throw conflict();
        } else
          await c.photos.insertOne(
            {
              _id: id,
              revision: 1,
              current: vid,
              filename,
              title: filename.replace(/\.[^.]+$/, '') || 'Photograph',
              alt: '',
              caption: '',
              credit: '',
              decorative: false,
              createdAt: new Date(),
              updatedAt: new Date(),
              status: 'active',
              collections: [],
            },
            { session },
          );
        const pieces = Math.ceil(original.length / block);
        await c.originals.insertOne(
          { _id: hash, pieces, version: vid },
          { session },
        );
        await c.bytes.insertMany(
          Array.from({ length: pieces }, (_, i) => ({
            _id: hash + ':' + i,
            data: original.subarray(i * block, (i + 1) * block),
          })),
          { session },
        );
        await persist(
          id,
          vid,
          hash,
          info,
          original.length,
          full,
          generated,
          session,
          who,
          'upload',
        );
        await audit(session, who, replace ? 'replace' : 'upload', id);
      });
      res.status(201).json({ id, version: vid });
    } finally {
      release(res);
    }
  });
  async function persist(
    id: string,
    vid: string,
    hash: string,
    info: Pick<Version, 'inputWidth' | 'inputHeight' | 'mime'>,
    originalBytes: number,
    crop: Version['composition'],
    prepared: Awaited<ReturnType<typeof renderImage>>,
    session: ClientSession,
    who: Actor,
    label: Version['label'],
  ) {
    await c.versions.insertOne(
      {
        _id: vid,
        mediaId: id,
        original: hash,
        ...info,
        originalBytes,
        composition: crop,
        variants: prepared.outputs.map(({ info }) => info),
        preview: prepared.preview.info,
        label,
        createdAt: new Date(),
        uploadedBy: who.email,
      },
      { session },
    );
    await c.bytes.insertMany(
      [
        { _id: vid + ':source', data: prepared.preview.data },
        ...prepared.outputs.map(({ info, data }) => ({
          _id: vid + ':' + info.format + ':' + info.width,
          data,
        })),
      ],
      { session },
    );
  }
  staff.post('/photos/:id/crop', gate('crop'), async (req, res) => {
    res.locals.editorialDecoding = true;
    try {
      const id = parse(mediaId, req.params.id);
      const input = parse(
        z.strictObject({
          revision: expected,
          version: mediaId,
          crop: composition,
        }),
        req.body,
      );
      const head = await c.photos.findOne({ _id: id, status: 'active' });
      const source = await c.versions.findOne({
        _id: input.version,
        mediaId: id,
      });
      if (!head || !source) throw missing();
      if (head.revision !== input.revision) throw conflict();
      const existing = await c.versions.findOne(
        {
          mediaId: id,
          original: source.original,
          label: 'crop',
          composition: input.crop,
        },
        { projection: { _id: 1 } },
      );
      if (existing) {
        res.json({ id, version: existing._id });
        return;
      }
      const entry = await c.originals.findOne({ _id: source.original });
      if (!entry) throw missing();
      const bytes = await c.bytes
        .find({
          _id: {
            $in: Array.from(
              { length: entry.pieces },
              (_, i) => source.original + ':' + i,
            ),
          },
        })
        .sort({ _id: 1 })
        .toArray();
      const original = Buffer.concat(bytes.map(({ data }) => bodyBytes(data)));
      if (
        bytes.length !== entry.pieces ||
        checksum(original) !== source.original
      )
        throw missing();
      const generated = await renderImage(original, source, input.crop);
      if (res.destroyed || req.aborted) return;
      const vid = randomUUID();
      await write(res, 'crop', async (session, who) => {
        const guard = await c.photos.updateOne(
          { _id: id, revision: input.revision, status: 'active' },
          { $inc: { revision: 1 }, $set: { updatedAt: new Date() } },
          { session },
        );
        if (!guard.matchedCount) throw conflict();
        await persist(
          id,
          vid,
          source.original,
          {
            inputWidth: source.inputWidth,
            inputHeight: source.inputHeight,
            mime: source.mime,
          },
          source.originalBytes,
          input.crop,
          generated,
          session,
          who,
          'crop',
        );
        await audit(session, who, 'crop', id);
      });
      res.status(201).json({ id, version: vid });
    } finally {
      release(res);
    }
  });
  staff.get('/preview/:id/:size', async (req, res) => {
    const version = await c.versions.findOne({
      _id: parse(mediaId, req.params.id),
    });
    if (!version) throw missing();
    const head = await c.photos.findOne(
      { _id: version.mediaId },
      { projection: { status: 1 } },
    );
    if (!head || head.status === 'withdrawn') throw missing();
    const small = version.variants.find(({ format }) => format === 'webp');
    const size = parse(
      z.enum(['source', 'thumb', 'composition', 'manifest', 'variant']),
      req.params.size,
    );
    if (size === 'manifest') {
      const prefix = '/api/workspace/editorial-media/preview/' + version._id;
      res.json({
        id: version._id,
        source: 'editorial',
        url: prefix + '/composition',
        composition: version.composition,
        variants: version.variants.map(({ format, width, height }) => ({
          format,
          width,
          height,
          url: prefix + '/variant?format=' + format + '&width=' + width,
        })),
      });
      return;
    }
    if (size === 'variant') {
      const requested = parse(
        z.strictObject({
          format: formats,
          width: z.coerce.number().int().min(1).max(1920),
        }),
        req.query,
      );
      const item = version.variants.find(
        ({ format, width }) =>
          format === requested.format && width === requested.width,
      );
      if (!item) throw missing();
      const bytes = await c.bytes.findOne({
        _id: version._id + ':' + item.format + ':' + item.width,
      });
      if (!bytes) throw missing();
      res.type(item.format).send(bodyBytes(bytes.data));
      return;
    }
    const choice =
      size === 'composition'
        ? (version.variants.find(
            ({ format, width }) => format === 'webp' && width >= 840,
          ) ??
          version.variants.filter(({ format }) => format === 'webp').at(-1))
        : small;
    const key =
      size === 'source' ? ':source' : choice ? ':webp:' + choice.width : '';
    const bytes = key
      ? await c.bytes.findOne({ _id: version._id + key })
      : null;
    if (!bytes) throw missing();
    res.type('webp').send(bodyBytes(bytes.data));
  });
  publicRoutes.get('/:id/:format/:width', async (req, res) => {
    if (environmentMode() === 'production') throw missing();
    const id = parse(mediaId, req.params.id),
      format = parse(formats, req.params.format);
    const width = parse(
      z.coerce.number().int().min(1).max(1920),
      req.params.width,
    );
    const version = await c.versions.findOne({ _id: id, public: true });
    if (
      !version ||
      !version.variants.some((v) => v.format === format && v.width === width) ||
      !(await c.photos.findOne(
        { _id: version.mediaId, status: { $ne: 'withdrawn' } },
        { projection: { _id: 1 } },
      ))
    )
      throw missing();
    const doc = await c.bytes.findOne({ _id: id + ':' + format + ':' + width });
    if (!doc) throw missing();
    res.set('Cache-Control', 'no-store').type(format).send(bodyBytes(doc.data));
  });
  const errors: import('express').ErrorRequestHandler = (
    error,
    _req,
    res,
    next,
  ) => {
    release(res);
    if (error instanceof WebsiteError) {
      res
        .set('Cache-Control', 'no-store')
        .status(error.status)
        .json({ code: error.code, message: error.message });
      return;
    }
    if (error instanceof MongoServerError && error.code === 11000) {
      res.status(409).json({
        code: 'MEDIA_CONFLICT',
        message: 'An identical image or newer revision already exists.',
      });
      return;
    }
    if (error instanceof multer.MulterError) {
      res.status(413).json({
        code: 'IMAGE_LIMIT',
        message: 'The photograph exceeds the upload limits.',
      });
      return;
    }
    next(error);
  };
  staff.use(errors);
  publicRoutes.use(errors);
  return { staff, publicRoutes };
}
