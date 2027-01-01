import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import sharp from 'sharp';
import { createApp } from '../server/app.js';
import { studioCollections } from '../server/database/database.js';
import { initialPhotos } from '../server/database/seed/seedData.js';
import { hashPassword } from '../server/modules/auth/password.js';
import { permissionSchema } from '../server/modules/iam/permissionGrants.js';
import {
  draftBody,
  type DraftBody,
  type Kind,
} from '../server/modules/website/content.js';
import {
  importSyntheticWebsite,
  readImport,
} from '../server/modules/website/importContent.js';
import { websiteCollections } from '../server/modules/website/storage.js';
import { blankWorkspace } from '../server/modules/workspace/workspaceCommands.js';

const uri = process.env.IAM_TEST_MONGODB_URI;
const password = 'Fixture-only-CMS-password-32!';
const testId = () => randomUUID().replaceAll('-', '');
const body = (heading: string): DraftBody =>
  draftBody.parse({
    title: heading,
    heading,
    seo: { title: heading, description: 'Local synthetic website page' },
    sections: [
      {
        type: 'text',
        key: 'intro',
        order: 0,
        visible: true,
        paragraphs: ['Published editorial content'],
        links: [],
      },
    ],
  });
const json = (value: object) => ({
  'Content-Type': 'application/json',
  ...value,
});

async function listen(t: TestContext, db: Db) {
  const server = createServer();
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const origin =
    'http://127.0.0.1:' + (server.address() as { port: number }).port;
  let app: Awaited<ReturnType<typeof createApp>>;
  const restart = async () => {
    if (app) {
      app.emit('shutdown');
      server.removeAllListeners('request');
    }
    app = await createApp({
      db,
      auth: { origin, studioOrigin: origin, secure: false, sameSite: 'lax' },
      workspaceAccess: { adminEmails: new Set(['owner@example.test']) },
    });
    server.on('request', app);
  };
  await restart();
  t.after(() => {
    app.emit('shutdown');
    server.closeAllConnections();
    server.close();
  });
  const request = (path: string, options?: RequestInit) =>
    fetch(origin + '/api' + path, options);
  const login = async (role: string) => {
    const response = await request('/workspace/login', {
      method: 'POST',
      headers: json({ Origin: origin }),
      body: JSON.stringify({ email: role + '@example.test', password }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie')!.split(';')[0];
  };
  return { origin, restart, request, login };
}
async function workspace(db: Db, roles: string[]) {
  const passwordHash = await hashPassword(password);
  await db.collection('users').insertMany(
    roles.map((role) => ({
      _id: role + '@example.test',
      emailNormalized: role + '@example.test',
      name: 'Fixture ' + role,
      role,
      ...(role === 'editor' && { teamAccess: true }),
      status: 'active',
      revision: 1,
      passwordHash,
      createdAt: new Date(),
    })),
  );
  await db.collection('workspaceData').insertOne({
    _id: 'studio',
    revision: 1,
    data: blankWorkspace(),
    replays: [],
  });
}
// The tests assert the wire payloads directly.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function response<T = any>(
  value: Promise<Response>,
  status = 200,
): Promise<T> {
  const result = await value;
  assert.equal(result.status, status, await result.clone().text());
  return result.json() as Promise<T>;
}
const prefix = '/workspace/website';
const pagePath = (slug: string) =>
  '/website/page?path=' + encodeURIComponent('/pages/' + slug);

test('Website CMS grants reject unauthorized assignments and protected publication grants', () => {
  assert.ok(
    permissionSchema.safeParse({
      website: {
        scope: 'all',
        export: false,
        drafts: true,
        stories: true,
        edit: true,
        seo: true,
      },
    }).success,
  );
  assert.equal(
    permissionSchema.safeParse({
      website: { scope: 'all', export: false, publish: true },
    }).success,
    false,
  );
  assert.equal(
    permissionSchema.safeParse({ website: { scope: 'all', export: true } })
      .success,
    false,
  );
  assert.equal(
    permissionSchema.safeParse({
      website: { scope: 'all', export: false, pages: true },
    }).success,
    false,
  );
});

test(
  'CMS API isolates drafts, safely publishes and restores, preserves IAM and historical media',
  { skip: !uri },
  async (t) => {
    const mongo = await MongoClient.connect(uri!);
    const db = mongo.db('cms3a_import_' + testId());
    t.after(async () => {
      await db.dropDatabase();
      await mongo.close();
    });
    await workspace(db, ['owner', 'manager', 'editor', 'portfolio-editor']);
    const { request, origin, restart, login } = await listen(t, db);
    const owner = await login('owner');
    const editor = await login('editor');
    const manager = await login('manager');
    const portfolio = await login('portfolio-editor');
    const memberId = randomUUID();
    const roleId = randomUUID();
    await studioCollections(db).accessRoles.insertOne({
      _id: roleId,
      name: 'Fixture story editor',
      kind: 'role',
      description: '',
      grants: {
        website: {
          scope: 'all',
          export: false,
          drafts: true,
          preview: true,
          stories: true,
          create: true,
          edit: true,
        },
      },
      revision: 1,
      archived: false,
    });
    await db.collection('teamMembers').insertOne({
      _id: memberId,
      name: 'Fixture story editor',
      active: true,
      revision: 1,
    });
    await db.collection('users').insertOne({
      _id: 'delegate@example.test',
      emailNormalized: 'delegate@example.test',
      role: 'custom',
      accessRoleId: roleId,
      memberId,
      status: 'active',
      passwordHash: await hashPassword(password),
      revision: 1,
      createdAt: new Date(),
    });
    const delegate = await login('delegate');
    const op = (
      command: object,
      status = 200,
      requestId = randomUUID(),
      cookie = owner,
    ) =>
      response(
        request(prefix + '/commands', {
          method: 'POST',
          headers: json({ Origin: origin, cookie }),
          body: JSON.stringify({ requestId, command }),
        }),
        status,
      );
    const get = (path: string, cookie = owner) =>
      response(request(prefix + path, { headers: { cookie } }));
    const create = (slug: string, heading: string, kind: Kind = 'page') =>
      op({ action: 'create', kind, slug, name: heading, body: body(heading) });
    const artifact = (release: string) =>
      get('/releases/' + release + '/local-artifact');
    const prepare = (...items: { id: string; revision: number }[]) =>
      op({
        action: 'prepare',
        include: items.map(({ id, revision }) => ({ id, revision })),
        remove: [],
      });
    const activate = async (release: string, requestId = randomUUID()) =>
      op(
        {
          action: 'activate-local',
          release,
          artifact: (await artifact(release)).artifact,
        },
        200,
        requestId,
      );

    assert.equal((await request('/website/release')).status, 404);
    assert.equal((await request(prefix + '/content')).status, 401);
    assert.equal((await get('/content?kind=story', delegate)).items.length, 0);
    const delegatedStory = await op(
      {
        action: 'create',
        kind: 'story',
        slug: 'delegated-story',
        name: 'Delegated story',
        body: { title: 'Delegated story', sections: [] },
      },
      200,
      randomUUID(),
      delegate,
    );
    assert.equal(
      (await get('/content/' + delegatedStory.id + '/preview', delegate)).head
        .kind,
      'story',
    );
    await op(
      {
        action: 'create',
        kind: 'page',
        slug: 'delegated-page',
        name: 'Denied',
        body: body('Denied'),
      },
      403,
      randomUUID(),
      delegate,
    );
    await op(
      {
        action: 'prepare',
        include: [{ id: delegatedStory.id, revision: 1 }],
        remove: [],
      },
      403,
      randomUUID(),
      delegate,
    );
    await studioCollections(db).accessRoles.updateOne(
      { _id: roleId },
      {
        $set: {
          grants: {
            website: {
              scope: 'all',
              export: false,
              drafts: true,
              stories: true,
            },
          },
        },
      },
    );
    await op(
      {
        action: 'save',
        id: delegatedStory.id,
        revision: 1,
        name: 'Denied after revocation',
        body: body('Denied'),
      },
      403,
      randomUUID(),
      delegate,
    );
    for (const cookie of [editor, manager, portfolio]) {
      assert.equal(
        (await request(prefix + '/content', { headers: { cookie } })).status,
        403,
      );
      await op(
        {
          action: 'create',
          kind: 'page',
          slug: 'blocked',
          name: 'Blocked',
          body: body('Blocked'),
        },
        403,
        randomUUID(),
        cookie,
      );
    }
    assert.equal(
      (await request('/studio/session', { headers: { cookie: portfolio } }))
        .status,
      200,
    );
    const business = await response(
      request('/workspace/operations/inventory', {
        headers: { cookie: owner },
      }),
    );
    assert.ok(business.data.settings.businessContact);
    assert.equal(JSON.stringify(business).includes('websiteContent'), false);

    await op(
      {
        action: 'create',
        kind: 'page',
        slug: 'preview',
        name: 'Reserved',
        body: body('Reserved'),
      },
      422,
    );
    await op(
      {
        action: 'create',
        kind: 'page',
        slug: 'invalid/slash',
        name: 'Invalid',
        body: body('Invalid'),
      },
      422,
    );
    await op(
      {
        action: 'create',
        kind: 'page',
        slug: 'unsafe',
        name: 'Unsafe',
        body: { ...body('Unsafe'), heading: '<script>alert(1)</script>' },
      },
      422,
    );
    await op(
      {
        action: 'create',
        kind: 'page',
        slug: 'unsafe',
        name: 'Unsafe',
        body: {
          ...body('Unsafe'),
          sections: [
            {
              type: 'links',
              key: 'bad',
              order: 0,
              visible: true,
              links: [{ label: 'Click', to: 'javascript:alert(1)' }],
            },
          ],
        },
      },
      422,
    );
    const incomplete = await op({
      action: 'create',
      kind: 'page',
      slug: 'incomplete',
      name: 'Incomplete',
      body: { title: 'Incomplete', sections: [] },
    });
    const prepRejected = await op(
      {
        action: 'prepare',
        include: [{ id: incomplete.id, revision: 1 }],
        remove: [],
      },
      422,
    );
    assert.equal(prepRejected.code, 'INCOMPLETE_CONTENT');
    const home = await create('home', 'Home', 'home');
    const first = await create('sample', 'Original heading');
    await op(
      {
        action: 'create',
        kind: 'page',
        slug: 'sample',
        name: 'Duplicate',
        body: body('Duplicate'),
      },
      409,
    );
    const edited = await op({
      action: 'save',
      id: first.id,
      revision: 1,
      name: 'Editorial owner label',
      body: body('Ready to publish'),
    });
    assert.equal(
      (await get('/content/' + first.id)).selected.body.heading,
      'Ready to publish',
    );
    assert.equal((await request(pagePath('sample'))).status, 404);

    const data = new FormData();
    const bytes = await sharp({
      create: { width: 8, height: 8, channels: 3, background: 'orange' },
    })
      .png()
      .toBuffer();
    data.append(
      'image',
      new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
      'cms-fixture.png',
    );
    const upload = await response(
      request('/branding', {
        method: 'POST',
        headers: { Origin: origin, cookie: owner },
        body: data,
      }),
      201,
    );
    const mediaBody = (heading: string) => ({
      ...body(heading),
      seo: {
        ...body(heading).seo,
        image: {
          source: 'branding',
          id: upload._id,
          alt: 'Synthetic orange brand',
        },
      },
    });
    await op(
      {
        action: 'save',
        id: first.id,
        revision: 2,
        name: 'Rejected private asset',
        body: mediaBody('Private asset'),
      },
      422,
    );
    const updatedSettings = await response(
      request('/workspace/commands?response=receipt', {
        method: 'POST',
        headers: json({ Origin: origin, cookie: owner }),
        body: JSON.stringify({
          revision: business.revision,
          requestId: randomUUID(),
          command: {
            type: 'settings.save',
            settings: {
              ...business.data.settings,
              quotationValidityDays:
                business.data.settings.quotationValidityDays ?? undefined,
              businessProfile: {
                branding: { logo: '/api/branding/assets/' + upload._id },
              },
            },
          },
        }),
      }),
    );
    assert.ok(updatedSettings.revision > business.revision);
    const branded = await op({
      action: 'save',
      id: first.id,
      revision: edited.revision,
      name: 'Editorial owner label',
      body: mediaBody('Ready to publish'),
    });
    const prepared = await prepare(branded, home);
    assert.equal(prepared.status, 'prepared');
    assert.equal((await request('/website/release')).status, 404);
    const sameActivationId = randomUUID();
    await activate(prepared.id, sameActivationId);
    assert.deepEqual(await activate(prepared.id, sameActivationId), {
      id: prepared.id,
      status: 'activated-local',
    });
    const published = await request(pagePath('sample'));
    assert.equal(published.status, 200);
    const etag = published.headers.get('etag')!;
    const publicRecord = await published.json();
    assert.equal(publicRecord.page.body.heading, 'Ready to publish');
    assert.equal(publicRecord.page.revision, branded.revision);
    assert.equal(
      publicRecord.page.assets[0].url,
      '/api/branding/assets/' + upload._id,
    );
    for (const privateValue of [
      'owner@example.test',
      'Editorial owner label',
      'epoch',
      'createdBy',
      'private',
    ])
      assert.equal(JSON.stringify(publicRecord).includes(privateValue), false);
    assert.equal(
      (
        await request(pagePath('sample'), {
          headers: { 'If-None-Match': etag },
        })
      ).status,
      304,
    );

    const settle = await Promise.all(
      ['Editor A', 'Editor B'].map(async (name) => {
        const res = await request(prefix + '/commands', {
          method: 'POST',
          headers: json({ Origin: origin, cookie: owner }),
          body: JSON.stringify({
            requestId: randomUUID(),
            command: {
              action: 'save',
              id: first.id,
              revision: branded.revision,
              name,
              body: body(name),
            },
          }),
        });
        return { status: res.status, value: await res.json() };
      }),
    );
    assert.deepEqual(settle.map(({ status }) => status).sort(), [200, 409]);
    const winning = settle.find(({ status }) => status === 200)!.value;
    const rejected = settle.find(({ status }) => status === 409)!.value;
    assert.equal(rejected.code, 'STALE_REVISION');
    assert.equal(rejected.current, winning.revision);
    assert.ok(rejected.rejected.body.heading);
    assert.equal(
      (await response(request(pagePath('sample')))).page.body.heading,
      'Ready to publish',
    );
    const invalid = await prepare(winning);
    assert.equal(
      (
        await op({
          action: 'activate-local',
          release: invalid.id,
          artifact: '0'.repeat(64),
        })
      ).failure,
      'verification-mismatch',
    );
    assert.equal((await response(request('/website/release'))).id, prepared.id);
    const racing = await Promise.all([prepare(winning), prepare(winning)]);
    const activation = await Promise.all(racing.map(({ id }) => activate(id)));
    assert.deepEqual(activation.map(({ status }) => status).sort(), [
      'activated-local',
      'failed',
    ]);
    assert.equal(
      await db
        .collection('workspaceAudit')
        .countDocuments({ action: 'website.publicationSucceeded' }),
      2,
    );
    const second = activation.find(
      ({ status }) => status === 'activated-local',
    )!;
    assert.equal((await response(request('/website/release'))).id, second.id);
    const businessActivity = await response(
      request('/workspace/business-activity?page=1', {
        headers: { cookie: owner },
      }),
    );
    assert.ok(
      businessActivity.items.some(
        ({ action }: { action: string }) =>
          action === 'website.publicationSucceeded',
      ),
    );
    assert.equal(
      (
        await request('/workspace/business-activity?page=1', {
          headers: { cookie: delegate },
        })
      ).status,
      403,
    );
    await op(
      { action: 'unpublish', id: home.id, revision: home.revision },
      422,
    );
    await op(
      { action: 'archive', id: first.id, revision: winning.revision },
      409,
    );
    const restored = await op({
      action: 'restore',
      id: first.id,
      revision: winning.revision,
      from: branded.revision,
    });
    assert.equal(
      (await get('/content/' + first.id)).selected.restoredFrom,
      branded.revision,
    );
    const discarded = await op({
      action: 'discard',
      id: first.id,
      revision: restored.revision,
    });
    assert.equal(
      (await get('/content/' + first.id)).selected.restoredFrom,
      winning.revision,
    );
    assert.equal(
      (
        await request('/branding/' + upload._id + '/discard', {
          method: 'POST',
          headers: { Origin: origin, cookie: owner },
        })
      ).status,
      409,
    );
    const removal = await op({
      action: 'unpublish',
      id: first.id,
      revision: discarded.revision,
    });
    const removing = await op({
      action: 'prepare',
      include: [],
      remove: [{ id: first.id, revision: removal.revision }],
    });
    await activate(removing.id);
    assert.equal((await request(pagePath('sample'))).status, 404);
    await op({ action: 'archive', id: first.id, revision: removal.revision });
    const rollback = await op({
      action: 'prepare-rollback',
      release: prepared.id,
    });
    await activate(rollback.id);
    assert.equal(
      (await response(request(pagePath('sample')))).page.revision,
      branded.revision,
    );
    assert.equal(
      (await request(pagePath('sample') + '&release=' + prepared.id)).status,
      409,
    );

    await restart();
    assert.equal((await response(request('/website/release'))).id, rollback.id);
    assert.equal(
      (await response(request(pagePath('sample')))).page.assets[0].url,
      publicRecord.page.assets[0].url,
    );

    if (process.env.CMS_IMPORT_FIXTURE) {
      const extracted = readImport(
        JSON.parse(await readFile(process.env.CMS_IMPORT_FIXTURE, 'utf8')),
      );
      assert.equal(extracted.evidence.length, 17);
      assert.equal(
        (await importSyntheticWebsite(db, extracted)).filter(
          ({ result }) => result === 'created',
        ).length,
        extracted.records.length - 1,
      );
      const imported = await websiteCollections(db).heads.findOne({
        kind: 'about',
        slug: 'about',
      });
      assert.ok(imported);
      await op({
        action: 'save',
        id: imported._id,
        revision: imported.revision,
        name: 'Owner replacement',
        body: body('Owner replacement'),
      });
      assert.ok(
        (await importSyntheticWebsite(db, extracted)).every(
          ({ result }) => result === 'preserved',
        ),
      );
      assert.equal(
        (await get('/content/' + imported._id)).selected.body.heading,
        'Owner replacement',
      );
      const importedHeads = await websiteCollections(db)
        .heads.find({
          $or: extracted.records.map(({ kind, slug }) => ({ kind, slug })),
        })
        .toArray();
      const roundtrip = await prepare(
        ...importedHeads.map(({ _id, revision }) => ({ id: _id, revision })),
      );
      assert.equal((await artifact(roundtrip.id)).routes, 21);
    }
    if (process.env.CMS_TEST_BACKUP === '1') {
      const scratch = await mkdtemp(resolve(tmpdir(), 'cms3a-backup-'));
      const restored = mongo.db('shree_restore_' + testId());
      t.after(async () => {
        await rm(scratch, { recursive: true, force: true });
      });
      try {
        const folder = (name: string) => resolve(scratch, name);
        for (const name of ['backup', 'work', 'documents'])
          await mkdir(folder(name), { mode: 0o700 });
        await writeFile(folder('uri'), uri!, { mode: 0o600 });
        await writeFile(folder('key'), randomBytes(32).toString('hex'), {
          mode: 0o600,
        });
        const env = {
          PATH: process.env.PATH,
          SHREE_BACKUP_KEY_FILE: folder('key'),
          SHREE_BACKUP_SCRATCH: folder('work'),
          SHREE_BACKUP_DESTINATION: folder('backup'),
          SHREE_BACKUP_DOCUMENTS: folder('documents'),
          SHREE_BACKUP_MONGO_URI_FILE: folder('uri'),
          SHREE_BACKUP_MONGO_DB: db.databaseName,
          SHREE_BACKUP_WRITERS_STOPPED: 'yes',
          SHREE_RESTORE_MONGO_URI: uri,
          SHREE_RESTORE_MONGO_DB: restored.databaseName,
          SHREE_RESTORE_OUTPUT: folder('restored'),
        };
        const run = (mode: string, extra = {}) =>
          JSON.parse(
            execFileSync(process.execPath, ['scripts/backup.mjs', mode], {
              env: { ...env, ...extra },
              encoding: 'utf8',
              timeout: 60_000,
              stdio: ['ignore', 'pipe', 'pipe'],
            }),
          );
        const result = run('backup');
        run('restore-rehearsal', {
          SHREE_RESTORE_ARCHIVE: resolve(folder('backup'), result.archive),
        });
        const restoredApp = await listen(t, restored);
        const restoredRelease = await response(
          restoredApp.request('/website/release'),
        );
        assert.equal(restoredRelease.id, rollback.id);
        const restoredPublic = await response(
          restoredApp.request(pagePath('sample')),
        );
        assert.deepEqual(restoredPublic.page, publicRecord.page);
        assert.equal(
          (
            await restoredApp.request(
              restoredPublic.page.assets[0].url.slice(4),
            )
          ).status,
          200,
        );
        assert.equal(
          (await restoredApp.request(pagePath('incomplete'))).status,
          404,
        );
        assert.equal(
          await websiteCollections(restored).releases.countDocuments({}),
          await websiteCollections(db).releases.countDocuments({}),
        );
        assert.ok(
          await websiteCollections(restored).heads.findOne({
            _id: incomplete.id,
          }),
        );
      } finally {
        await restored.dropDatabase();
      }
    }
  },
);

test(
  'CMS large release is bounded, cursor-indexed, and separate from workspace inventory',
  { skip: !uri || process.env.CMS_TEST_PERF !== '1' },
  async (t) => {
    const commands: { name: string; collection?: string }[] = [];
    const mongo = new MongoClient(uri!, { monitorCommands: true });
    mongo.on('commandStarted', ({ commandName, command }) =>
      commands.push({ name: commandName, collection: command[commandName] }),
    );
    const db = mongo.db('cms3a_perf_' + testId());
    t.after(async () => {
      await db.dropDatabase();
      await mongo.close();
    });
    await workspace(db, ['owner']);
    const bootStart = performance.now();
    const { request, origin, login } = await listen(t, db);
    const startupMs = performance.now() - bootStart;
    const owner = await login('owner');
    const store = websiteCollections(db);
    const curated = initialPhotos.slice(0, 8);
    const now = new Date();
    const seeds = Array.from({ length: 700 }, (_, i) => {
      const kind: Kind = i < 100 ? 'page' : i < 600 ? 'story' : 'service';
      const value = body('Synthetic record ' + i);
      value.sections.push({
        type: 'gallery',
        key: 'gallery',
        order: 1,
        visible: true,
        media: curated.slice(0, i < 100 ? 8 : 7).map(({ id, alt }) => ({
          source: 'placement',
          id,
          alt: alt || 'Synthetic editorial cover',
        })),
      });
      return {
        head: {
          _id: randomUUID(),
          kind,
          slug: 'fixture-' + i,
          name: value.title,
          revision: 3,
          status: 'draft' as const,
          createdAt: now,
          updatedAt: now,
        },
        value,
      };
    });
    await store.heads.insertMany(seeds.map(({ head }) => head));
    await store.revisions.insertMany(
      seeds.flatMap(({ head, value }) =>
        [1, 2, 3].map((revision) => ({
          contentId: head._id,
          revision,
          body: value,
          author: 'owner@example.test',
          createdAt: now,
        })),
      ),
    );
    const op = (command: object) =>
      response(
        request(prefix + '/commands', {
          method: 'POST',
          headers: json({ Origin: origin, cookie: owner }),
          body: JSON.stringify({ requestId: randomUUID(), command }),
        }),
      );
    const samples: Record<
      string,
      { ms: number; commands: number; bytes: number }[]
    > = {};
    async function measure<T>(operation: string, fn: () => Promise<T>) {
      const start = performance.now(),
        count = commands.length;
      const result = await fn();
      (samples[operation] ??= []).push({
        ms: Number((performance.now() - start).toFixed(2)),
        commands: commands.length - count,
        bytes: Buffer.byteLength(JSON.stringify(result)),
      });
      return result;
    }
    const prepared = await measure('prepare', () =>
      op({
        action: 'prepare',
        include: seeds.map(({ head }) => ({ id: head._id, revision: 3 })),
        remove: [],
      }),
    );
    const simulated = await response(
      request(prefix + '/releases/' + prepared.id + '/local-artifact', {
        headers: { cookie: owner },
      }),
    );
    await measure('activate', () =>
      op({
        action: 'activate-local',
        release: prepared.id,
        artifact: simulated.artifact,
      }),
    );
    for (let run = 0; run < 10; run++) {
      const collection = await measure('publishedCollection', () =>
        response(request('/website/collection?kind=story&limit=10')),
      );
      assert.equal(collection.items.length, 10);
      assert.ok(collection.next);
      const next = await response(
        request(
          '/website/collection?kind=story&limit=10&after=' + collection.next,
        ),
      );
      assert.ok(
        !next.items.some(({ id }: { id: string }) =>
          collection.items.some((first: { id: string }) => first.id === id),
        ),
      );
      await measure('publishedPage', () =>
        response(request(pagePath('fixture-0'))),
      );
      await measure('inventory', () =>
        response(
          request('/workspace/operations/inventory', {
            headers: { cookie: owner },
          }),
        ),
      );
    }
    const explain = await store.entries
      .find({ releaseId: prepared.id, kind: 'story' })
      .sort({ contentId: 1 })
      .limit(10)
      .explain('executionStats');
    assert.match(
      JSON.stringify(explain.queryPlanner.winningPlan),
      /releaseId_1_kind_1_contentId_1/,
    );
    assert.equal(explain.executionStats.totalDocsExamined, 10);
    assert.ok(samples.inventory.every(({ commands: count }) => count < 10));
    t.diagnostic(
      JSON.stringify({
        startupMs,
        records: seeds.length,
        mediaReferences: 5000,
        revisions: 2100,
        index: explain.executionStats.totalDocsExamined,
        samples,
      }),
    );
  },
);
