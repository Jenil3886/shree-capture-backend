import { planRoutes, checkRoute, protectedPath } from './seoRoutes.js';
import { mediaStore } from '../editorial-media/model.js';
import { resolveEditorial } from '../editorial-media/releaseAssets.js';
import { randomUUID } from 'node:crypto';
import { MongoServerError, type ClientSession, type Db } from 'mongodb';
import {
  eligibleSlug,
  mediaOf,
  pathFor,
  publicBody,
  requiredSystem,
  type DraftBody,
} from './content.js';
import type { WebsiteCommand } from './commands.js';
import { websiteAccess, type websiteWriteActor } from './authorization.js';
import { resolveMedia, mediaKey } from './media.js';
import {
  digest,
  localArtifact,
  localPublication,
  validateRelease,
  WebsiteError,
  type PublicationVerifier,
} from './publication.js';
import {
  websiteCollections,
  type ContentHead,
  type Release,
  type ReleaseEntry,
} from './storage.js';
import type { StudioCollections } from '../../database/database.js';

type Actor = Awaited<ReturnType<typeof websiteWriteActor>>;
type ContentCommand = Extract<WebsiteCommand, { id: string }>;
const cap = 1000;
const missingContent = () =>
  new WebsiteError(404, 'CMS_NOT_FOUND', 'Content or revision was not found.');
const missingRelease = () =>
  new WebsiteError(404, 'RELEASE_NOT_FOUND', 'Release was not found.');

export function websiteRepository(
  db: Db,
  studio: StudioCollections,
  verifier: PublicationVerifier = localPublication,
) {
  const c = websiteCollections(db);
  const editorial = mediaStore(db);
  async function mediaHeads(ids: string[], session: ClientSession) {
    if (!ids.length) return undefined;
    const rows = await editorial.versions
      .find({ _id: { $in: ids } }, { session, projection: { mediaId: 1 } })
      .toArray();
    return [...new Set(rows.map(({ mediaId }) => mediaId))].sort();
  }
  const references = (refs: ReturnType<typeof mediaOf>) => [
    ...new Set(
      refs.filter(({ source }) => source === 'editorial').map(({ id }) => id),
    ),
  ];
  const current = (session?: ClientSession) =>
    c.state.findOne({ _id: 'website' }, { session });
  const releaseRows = (id: string, session?: ClientSession) =>
    c.entries
      .find({ releaseId: id }, { session })
      .sort({ contentId: 1 })
      .limit(cap + 1)
      .toArray();

  async function audit(
    actor: Actor,
    op: string,
    requestId: string,
    session: ClientSession,
    details: {
      target?: string;
      revision?: number;
      previousRevision?: number;
      outputId?: string;
      result?: 'success' | 'failure';
    } = {},
  ) {
    await studio.workspaceAudit.insertOne(
      {
        actor: actor.email,
        action: 'website.' + op,
        operationId: requestId,
        category: 'business',
        timestamp: new Date(),
        result: 'success',
        ...details,
      },
      { session },
    );
  }
  async function advance(session: ClientSession) {
    await c.state.updateOne(
      { _id: 'website' },
      { $inc: { epoch: 1 }, $setOnInsert: { active: null } },
      { session, upsert: true },
    );
  }

  async function validateMedia(body: DraftBody, session: ClientSession) {
    const resolved = await resolveMedia(db, mediaOf(body), session);
    if (!resolved.assets)
      throw new WebsiteError(
        422,
        'UNRESOLVED_MEDIA',
        'Choose a public branding asset or a curated placement.',
        resolved.unavailable,
      );
  }

  async function saveRevision(
    head: ContentHead,
    body: DraftBody,
    actor: Actor,
    session: ClientSession,
    restoredFrom?: number,
  ) {
    await c.revisions.insertOne(
      {
        contentId: head._id,
        revision: head.revision,
        body,
        ...(await mediaHeads(references(mediaOf(body)), session).then(
          (ids) => ids && { editorialMediaIds: ids },
        )),
        author: actor.email,
        createdAt: head.updatedAt,
        ...(restoredFrom !== undefined && { restoredFrom }),
      },
      { session },
    );
  }

  async function change(
    command: ContentCommand,
    actor: Actor,
    requestId: string,
    session: ClientSession,
  ) {
    const before = await c.heads.findOne({ _id: command.id }, { session });
    if (!before) throw missingContent();
    websiteAccess(
      actor,
      command.action === 'save' || command.action === 'discard'
        ? 'edit'
        : 'owner',
      before.kind,
    );
    if (before.revision !== command.revision)
      throw new WebsiteError(
        409,
        'STALE_REVISION',
        'A newer revision is available.',
        {
          id: before._id,
          expected: command.revision,
          current: before.revision,
          ...(command.action === 'save' && {
            rejected: { name: command.name, body: command.body },
          }),
        },
      );
    const old = await c.revisions.findOne(
      { contentId: before._id, revision: before.revision },
      { session },
    );
    if (!old) throw missingContent();
    if (command.action === 'save' && before.status === 'archived')
      throw new WebsiteError(
        409,
        'ARCHIVED_CONTENT',
        'Restore an archived revision before editing.',
      );
    const head: ContentHead = {
      ...before,
      revision: before.revision + 1,
      updatedAt: new Date(),
    };
    let body = old.body;
    let restoredFrom: number | undefined;
    const active =
      command.action === 'discard' || command.action === 'archive'
        ? await current(session)
        : undefined;
    const published = active?.active
      ? await c.entries.findOne(
          { releaseId: active.active, contentId: before._id },
          { session, projection: { revision: 1 } },
        )
      : null;
    switch (command.action) {
      case 'save':
        if (digest(old.body.seo) !== digest(command.body.seo))
          websiteAccess(actor, 'seo', head.kind);
        if (
          (old.body.seo?.noindex ?? false) !==
            (command.body.seo?.noindex ?? false) ||
          old.body.seo?.routeSlug !== command.body.seo?.routeSlug
        )
          websiteAccess(actor, 'owner');
        checkRoute(head.kind, command.body.seo?.routeSlug);
        body = command.body;
        head.name = command.name;
        head.status = 'draft';
        break;
      case 'restore':
        restoredFrom = command.from;
        head.status = 'draft';
        break;
      case 'discard':
        if (head.status === 'archived')
          throw new WebsiteError(
            409,
            'ARCHIVED_CONTENT',
            'Restore an archived revision first.',
          );
        restoredFrom = published?.revision;
        head.status = published ? 'draft' : 'unpublished';
        break;
      case 'archive':
      case 'unpublish':
        if (
          requiredSystem(head.kind) ||
          protectedPath(pathFor(head.kind, head.slug))
        )
          throw new WebsiteError(
            422,
            'ESSENTIAL_CONTENT',
            'The system page cannot be removed.',
          );
        if (command.action === 'archive' && published)
          throw new WebsiteError(
            409,
            'PUBLISHED_CONTENT',
            'Activate its removal before archiving.',
          );
        head.status = command.action === 'archive' ? 'archived' : 'unpublished';
        break;
    }
    if (restoredFrom !== undefined) {
      const source = await c.revisions.findOne(
        { contentId: head._id, revision: restoredFrom },
        { session },
      );
      if (!source) throw missingContent();
      if (digest(old.body.seo) !== digest(source.body.seo))
        websiteAccess(actor, 'seo', head.kind);
      body = source.body;
    }
    if (!!old.body.seo?.noindex !== !!body.seo?.noindex)
      websiteAccess(actor, 'owner');
    if (old.body.seo?.routeSlug !== body.seo?.routeSlug) {
      if (protectedPath(pathFor(head.kind, head.slug)))
        throw new WebsiteError(
          422,
          'ESSENTIAL_CONTENT',
          'This page uses a fixed URL.',
        );
      websiteAccess(actor, 'owner');
      const desired = body.seo?.routeSlug ?? head.slug;
      const other = await c.heads.findOne(
        { kind: head.kind, slug: desired, _id: { $ne: head._id } },
        { session },
      );
      if (other)
        throw new WebsiteError(
          409,
          'DUPLICATE_ROUTE',
          'Another record already uses this slug.',
        );
    }
    if (digest(mediaOf(old.body)) !== digest(mediaOf(body)))
      await validateMedia(body, session);
    await advance(session);
    await c.heads.replaceOne(
      { _id: head._id, revision: before.revision },
      head,
      { session },
    );
    await saveRevision(head, body, actor, session, restoredFrom);
    await audit(actor, command.action, requestId, session, {
      target: head._id,
      revision: head.revision,
      previousRevision: before.revision,
    });
    if (digest(mediaOf(old.body)) !== digest(mediaOf(body)))
      await audit(actor, 'mediaChanged', requestId, session, {
        target: head._id,
        revision: head.revision,
        previousRevision: before.revision,
      });
    return { id: head._id, revision: head.revision, status: head.status };
  }

  async function prepare(
    command: Extract<
      WebsiteCommand,
      { action: 'prepare' | 'prepare-rollback' }
    >,
    actor: Actor,
    requestId: string,
    session: ClientSession,
  ) {
    const state = await current(session);
    const id = randomUUID();
    let entries: ReleaseEntry[];
    if (command.action === 'prepare-rollback') {
      const source = await c.releases.findOne(
        { _id: command.release, status: 'activated-local' },
        { session },
      );
      if (!source) throw missingRelease();
      entries = (await releaseRows(source._id, session)).map((row) => ({
        ...row,
        releaseId: id,
      }));
      if (state?.active) {
        const retained = new Set(entries.map(({ contentId }) => contentId));
        const removed = (await releaseRows(state.active, session)).find(
          (row) =>
            (requiredSystem(row.kind) || row.path === '/stories') &&
            !retained.has(row.contentId),
        );
        if (removed)
          throw new WebsiteError(
            422,
            'ESSENTIAL_CONTENT',
            'Rollback must retain current system pages.',
            { contentId: removed.contentId },
          );
      }
    } else {
      const selection = [...command.include, ...command.remove];
      if (
        !selection.length ||
        new Set(selection.map(({ id }) => id)).size !== selection.length
      )
        throw new WebsiteError(
          422,
          'INVALID_SELECTION',
          'Select distinct revisions to publish or remove.',
        );
      const heads = new Map(
        (
          await c.heads
            .find({ _id: { $in: selection.map(({ id }) => id) } }, { session })
            .toArray()
        ).map((row) => [row._id, row]),
      );
      for (const item of selection) {
        const head = heads.get(item.id);
        if (!head) throw missingContent();
        if (head.revision !== item.revision)
          throw new WebsiteError(
            409,
            'STALE_REVISION',
            'A selected revision changed.',
            { id: item.id, expected: item.revision, current: head.revision },
          );
      }
      const changed = await c.revisions
        .find(
          {
            $or: command.include.length
              ? command.include.map(({ id, revision }) => ({
                  contentId: id,
                  revision,
                }))
              : [{ contentId: '' }],
          },
          { session },
        )
        .toArray();
      const merged = new Map<string, ReleaseEntry>(
        (state?.active ? await releaseRows(state.active, session) : []).map(
          (row) => [row.contentId, { ...row, releaseId: id }],
        ),
      );
      for (const item of command.remove) {
        const head = heads.get(item.id)!;
        if (
          head.status !== 'unpublished' ||
          requiredSystem(head.kind) ||
          pathFor(head.kind, head.slug) === '/stories' ||
          !merged.delete(head._id)
        )
          throw new WebsiteError(
            422,
            'INVALID_REMOVAL',
            'Mark eligible published content for removal first.',
            { id: head._id },
          );
      }
      const draftEntries: ReleaseEntry[] = changed.map(
        ({ contentId, revision, body }) => {
          const head = heads.get(contentId)!;
          if (head.status !== 'draft')
            throw new WebsiteError(
              422,
              'INVALID_DRAFT',
              'Select a current editable draft.',
              { id: head._id },
            );
          return {
            releaseId: id,
            contentId,
            revision,
            kind: head.kind,
            slug: body.seo?.routeSlug ?? head.slug,
            path: pathFor(head.kind, body.seo?.routeSlug ?? head.slug),
            body: publicBody(body),
            assets: [],
          };
        },
      );
      if (draftEntries.length !== command.include.length)
        throw missingContent();
      const resolved = await resolveMedia(
        db,
        draftEntries.flatMap(({ body }) => mediaOf(body)),
        session,
      );
      if (!resolved.assets)
        throw new WebsiteError(
          422,
          'UNRESOLVED_MEDIA',
          'Choose a public branding asset or a curated placement.',
          resolved.unavailable,
        );
      for (const row of draftEntries) {
        const refs = new Set(mediaOf(row.body).map(mediaKey));
        merged.set(row.contentId, {
          ...row,
          assets: [...refs].sort().map((key) => resolved.assets.get(key)!),
        });
      }
      entries = [...merged.values()];
    }
    if (!entries.length || entries.length > cap)
      throw new WebsiteError(
        422,
        'RELEASE_SIZE',
        'A release needs 1 to 1,000 content items.',
      );
    const editorialIds = references(
      entries.flatMap(({ body }) => mediaOf(body)),
    );
    if (
      (await resolveEditorial(db, editorialIds, session, true)).size !==
      editorialIds.length
    )
      throw new WebsiteError(
        422,
        'WITHDRAWN_MEDIA',
        'A photograph was withdrawn. Replace it before preparing a release.',
      );
    validateRelease(entries);
    const versionHeads = new Map(
      editorialIds.length
        ? (
            await editorial.versions
              .find(
                { _id: { $in: editorialIds } },
                { session, projection: { mediaId: 1 } },
              )
              .toArray()
          ).map(({ _id, mediaId }) => [_id, mediaId])
        : [],
    );
    const previous = state?.active
      ? await c.releases.findOne({ _id: state.active }, { session })
      : null;
    const history = planRoutes(
      previous?.history ?? [],
      state?.active ? await releaseRows(state.active, session) : [],
      entries,
      command.action === 'prepare-rollback',
    );
    const release: Release = {
      history,
      _id: id,
      previous: state?.active ?? null,
      epoch: state?.epoch ?? 0,
      status: 'prepared',
      checksum: localArtifact(entries).checksum,
      createdAt: new Date(),
      createdBy: actor.email,
      contentCount: entries.length,
      routeCount: entries.filter(({ path }) => path !== null).length,
      ...(command.action === 'prepare-rollback' && {
        rollbackOf: command.release,
      }),
    };
    await c.releases.insertOne(release, { session });
    // Driver assigns _id; never carry the internal identifier from an earlier release.
    await c.entries.insertMany(
      entries.map(
        ({
          releaseId,
          contentId,
          revision,
          kind,
          slug,
          path,
          body,
          assets,
        }) => ({
          releaseId,
          contentId,
          revision,
          kind,
          slug,
          path,
          body,
          assets,
          ...(versionHeads.size && {
            editorialMediaIds: [
              ...new Set(
                references(mediaOf(body)).map((id) => versionHeads.get(id)!),
              ),
            ],
          }),
        }),
      ),
      { session },
    );
    await audit(actor, 'publicationRequested', requestId, session, {
      outputId: id,
    });
    return {
      id,
      status: release.status,
      checksum: release.checksum,
      previous: release.previous,
    };
  }

  async function activate(
    command: Extract<WebsiteCommand, { action: 'activate-local' }>,
    actor: Actor,
    requestId: string,
    session: ClientSession,
  ) {
    const release = await c.releases.findOne(
      { _id: command.release },
      { session },
    );
    if (!release) throw missingRelease();
    if (release.status === 'activated-local')
      return { id: release._id, status: release.status };
    if (release.status === 'failed')
      return {
        id: release._id,
        status: release.status,
        failure: release.failure,
      };
    const state = await current(session);
    const rows = await releaseRows(release._id, session);
    const outdated =
      release.previous !== (state?.active ?? null) ||
      release.epoch !== (state?.epoch ?? 0);
    const ids = references(rows.flatMap(({ body }) => mediaOf(body)));
    const valid =
      !outdated &&
      (await resolveEditorial(db, ids, session, true)).size === ids.length &&
      rows.length === release.contentCount &&
      (await verifier.verify(rows, release.checksum, command.artifact));
    if (!valid) {
      const failure = outdated ? 'outdated-release' : 'verification-mismatch';
      await c.releases.updateOne(
        { _id: release._id },
        { $set: { status: 'failed', failure } },
        { session },
      );
      await audit(actor, 'publicationFailed', requestId, session, {
        outputId: release._id,
        result: 'failure',
      });
      return { id: release._id, status: 'failed', failure };
    }
    await c.state.updateOne(
      { _id: 'website' },
      { $set: { active: release._id }, $inc: { epoch: 1 } },
      { session, upsert: true },
    );
    if (ids.length)
      await editorial.versions.updateMany(
        { _id: { $in: ids } },
        { $set: { public: true } },
        { session },
      );
    await c.releases.updateOne(
      { _id: release._id },
      { $set: { status: 'activated-local', activatedAt: new Date() } },
      { session },
    );
    await audit(actor, 'publicationSucceeded', requestId, session, {
      outputId: release._id,
    });
    return { id: release._id, status: 'activated-local' };
  }

  async function mutate(
    requestId: string,
    command: WebsiteCommand,
    authorize: (session: ClientSession) => Promise<Actor>,
  ) {
    const signature = digest(command);
    const run = () =>
      db.client.withSession((session) =>
        session.withTransaction(async () => {
          const actor = await authorize(session);
          if (command.action === 'create') {
            websiteAccess(actor, 'create', command.kind);
            if (command.body.seo) websiteAccess(actor, 'seo', command.kind);
            if (command.body.seo?.noindex || command.body.seo?.routeSlug)
              websiteAccess(actor, 'owner');
            checkRoute(command.kind, command.body.seo?.routeSlug);
          } else if (
            !('id' in command) ||
            !['save', 'discard'].includes(command.action)
          )
            websiteAccess(actor, 'owner');
          else {
            const head = await c.heads.findOne(
              { _id: command.id },
              { session, projection: { kind: 1 } },
            );
            if (!head) throw missingContent();
            websiteAccess(actor, 'edit', head.kind);
          }
          const entry = await c.receipts.findOne(
            { _id: requestId },
            { session },
          );
          if (entry) {
            if (entry.actor !== actor.email || entry.signature !== signature)
              throw new WebsiteError(
                409,
                'REPLAY_MISMATCH',
                'This request identifier was already used.',
              );
            if (command.action === 'create')
              websiteAccess(actor, 'create', command.kind);
            return entry.result;
          }
          let result: object;
          if (command.action === 'create') {
            if (!eligibleSlug(command.kind, command.slug))
              throw new WebsiteError(
                422,
                'RESERVED_ROUTE',
                'This slug is reserved.',
              );
            const now = new Date();
            const head: ContentHead = {
              _id: randomUUID(),
              revision: 1,
              status: 'draft',
              kind: command.kind,
              slug: command.slug,
              name: command.name,
              createdAt: now,
              updatedAt: now,
            };
            await validateMedia(command.body, session);
            await advance(session);
            await c.heads.insertOne(head, { session });
            await saveRevision(head, command.body, actor, session);
            await audit(actor, 'create', requestId, session, {
              target: head._id,
              revision: 1,
            });
            if (mediaOf(command.body).length)
              await audit(actor, 'mediaChanged', requestId, session, {
                target: head._id,
                revision: 1,
              });
            result = { id: head._id, revision: 1, status: head.status };
          } else if ('id' in command)
            result = await change(command, actor, requestId, session);
          else if (command.action === 'activate-local')
            result = await activate(command, actor, requestId, session);
          else {
            try {
              result = await prepare(command, actor, requestId, session);
            } catch (error) {
              if (!(error instanceof WebsiteError && error.status < 500))
                throw error;
              await audit(actor, 'publicationRejected', requestId, session, {
                result: 'failure',
              });
              result = {
                rejectedPublication: {
                  status: error.status,
                  code: error.code,
                  message: error.message,
                  details: error.details,
                },
              };
            }
          }
          await c.receipts.insertOne(
            {
              _id: requestId,
              actor: actor.email,
              signature,
              result,
              createdAt: new Date(),
            },
            { session },
          );
          return result;
        }),
      );
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof MongoServerError) || error.code !== 11000)
        throw error;
      // A parallel request can commit just before a receipt or initial pointer upsert.
      if (error.keyPattern?.kind)
        throw new WebsiteError(
          409,
          'DUPLICATE_SLUG',
          'This content type already uses the slug.',
        );
      try {
        return await run();
      } catch (second) {
        if (second instanceof MongoServerError && second.code === 11000)
          throw new WebsiteError(
            409,
            second.keyPattern?.kind ? 'DUPLICATE_SLUG' : 'WRITE_CONFLICT',
            'Another request saved this resource. Reload and retry.',
          );
        throw second;
      }
    }
  }
  return { ...c, current, releaseRows, mutate };
}
