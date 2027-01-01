import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { MongoClient, type Db } from 'mongodb';
import sharp from 'sharp';
import { createApp } from '../server/app.js';
import { studioCollections } from '../server/database/database.js';
import { hashPassword } from '../server/modules/auth/password.js';
import { blankWorkspace } from '../server/modules/workspace/workspaceCommands.js';
import {
  inspectImage,
  maxBytes,
  renderImage,
} from '../server/modules/editorial-media/processImage.js';
import { full, mediaStore } from '../server/modules/editorial-media/model.js';

const uri = process.env.IAM_TEST_MONGODB_URI;
const password = 'Editorial-fixture-No-Shared-Passwords!';
async function image(color: string, orientation = 1) {
  return sharp({
    create: { width: 900, height: 600, channels: 3, background: color },
  })
    .withMetadata({
      orientation,
      exif: {
        IFD0: { Artist: 'Private image owner' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '21/1 0/1 0/1' },
      },
    })
    .jpeg({ quality: 96 })
    .toBuffer();
}
test('editorial image processing respects orientation, validates decoder formats and removes metadata', async () => {
  const bytes = await image('#67523a', 6);
  const input = await inspectImage(bytes, 'image/jpeg');
  assert.deepEqual(input, {
    mime: 'image/jpeg',
    inputWidth: 600,
    inputHeight: 900,
  });
  await assert.rejects(inspectImage(bytes, 'image/png'));
  const result = await renderImage(bytes, input);
  assert.ok(result.outputs.some(({ info }) => info.format === 'avif'));
  for (const { info, data } of result.outputs) {
    const meta = await sharp(data).metadata();
    assert.equal(meta.width, info.width);
    assert.ok(info.width <= 600);
    assert.equal(meta.exif, undefined);
    assert.equal(meta.orientation, undefined);
    assert.equal(meta.space, 'srgb');
  }
  const portrait = await renderImage(bytes, input, {
    ...full,
    rotation: 90,
    width: 0.6,
    height: 0.8,
    slot: 'mobile-hero',
  });
  assert.ok(portrait.outputs.every(({ info }) => info.width <= 540));

  await assert.rejects(
    inspectImage(Buffer.alloc(maxBytes + 1), 'image/jpeg'),
    /upload limit/,
  );
  const large = await sharp({
    create: { width: 6000, height: 4000, channels: 3, background: '#956c43' },
  })
    .jpeg()
    .toBuffer();
  const largeInfo = await inspectImage(large, 'image/jpeg');
  assert.equal(largeInfo.inputWidth * largeInfo.inputHeight, 24_000_000);
  const largeResult = await renderImage(large, largeInfo);
  assert.equal(
    Math.max(...largeResult.outputs.map(({ info }) => info.width)),
    1920,
  );

  const transparent = await sharp({
    create: { width: 120, height: 96, channels: 4, background: '#956c437f' },
  })
    .png()
    .toBuffer();
  const alpha = await renderImage(
    transparent,
    await inspectImage(transparent, 'image/png'),
  );
  for (const { data, info } of alpha.outputs) {
    assert.equal(info.width, 120);
    assert.equal((await sharp(data).metadata()).hasAlpha, true);
    assert.equal(
      (await inspectImage(data, 'image/' + info.format)).inputWidth,
      120,
    );
  }
});

test(
  'editorial media uploads, crops, collections, local release, withdrawal and encrypted restore',
  { skip: !uri },
  async (t) => {
    const commands: string[] = [];
    const mongo = await MongoClient.connect(uri!, { monitorCommands: true });
    mongo.on('commandStarted', ({ commandName }) => commands.push(commandName));
    const db = mongo.db('editorial_test_' + randomUUID().replaceAll('-', ''));
    t.after(async () => {
      await db.dropDatabase();
      await mongo.close();
    });
    const c = studioCollections(db);
    const passwordHash = await hashPassword(password);
    for (const role of ['owner', 'editor', 'portfolio-editor'] as const)
      await c.users.insertOne({
        _id: role + '@fixture.test',
        emailNormalized: role + '@fixture.test',
        role,
        status: 'active',
        revision: 1,
        passwordHash,
        teamAccess: role === 'editor',
        createdAt: new Date(),
      });
    await c.workspaceData.insertOne({
      _id: 'studio',
      revision: 1,
      data: blankWorkspace(),
      replays: [],
    });
    async function start(target: Db) {
      const server = createServer();
      await once(server.listen(0, '127.0.0.1'), 'listening');
      const base =
        'http://127.0.0.1:' + (server.address() as { port: number }).port;
      const app = await createApp({
        db: target,
        auth: {
          origin: base,
          studioOrigin: base,
          secure: false,
          sameSite: 'lax',
        },
        workspaceAccess: { adminEmails: new Set(['owner@fixture.test']) },
      });
      server.on('request', app);
      function close() {
        app.emit('shutdown');
        server.closeAllConnections();
        server.close();
      }
      t.after(close);
      return { base, close };
    }
    let service = await start(db);
    async function login(role: string) {
      const result = await fetch(service.base + '/api/workspace/login', {
        method: 'POST',
        headers: { Origin: service.base, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: role + '@fixture.test', password }),
      });
      assert.equal(result.status, 200, await result.clone().text());
      return result.headers.get('set-cookie')!.split(';')[0];
    }
    let owner = await login('owner');
    const editor = await login('editor'),
      portfolio = await login('portfolio-editor');
    const staff = '/api/workspace/editorial-media';
    const cms = '/api/workspace/website';
    async function request(path: string, input?: object, cookie = owner) {
      return fetch(service.base + path, {
        headers: {
          cookie,
          Origin: service.base,
          ...(input && { 'Content-Type': 'application/json' }),
        },
        ...(input && { method: 'POST', body: JSON.stringify(input) }),
      });
    }
    async function upload(
      data: Buffer,
      mime = 'image/jpeg',
      suffix = '',
      cookie = owner,
    ) {
      const form = new FormData();
      form.set(
        'image',
        new Blob([new Uint8Array(data)], { type: mime }),
        'Fixture wedding.jpg',
      );
      return fetch(service.base + staff + '/uploads' + suffix, {
        method: 'POST',
        headers: { Origin: service.base, cookie },
        body: form,
      });
    }
    // The wire contract assertions below cover fields directly.
    async function json(
      promise: Promise<Response>,
      status = 200,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ): Promise<any> {
      const result = await promise;
      assert.equal(result.status, status, await result.clone().text());
      return result.json();
    }
    const cmd = (command: object, status = 200) =>
      json(
        request(cms + '/commands', { requestId: randomUUID(), command }),
        status,
      );
    assert.equal(
      (await request(staff + '/photos', undefined, editor)).status,
      403,
    );
    assert.equal(
      (await request(staff + '/photos', undefined, portfolio)).status,
      403,
    );
    assert.equal(
      (await request('/api/studio/session', undefined, portfolio)).status,
      200,
    );
    const source = await image('#956c43');
    await json(upload(source, 'image/png'), 422);
    const before = performance.now(),
      memory = process.memoryUsage().rss;
    const first = await json(upload(source), 201);
    t.diagnostic(
      JSON.stringify({
        uploadMs: performance.now() - before,
        backendRssDelta: process.memoryUsage().rss - memory,
        bytes: source.length,
      }),
    );
    const second = await json(upload(await image('#295e72', 6)), 201);
    await json(upload(source), 409);
    const album = await json(
      request(staff + '/collections', {
        data: {
          title: 'Weddings',
          description: 'Synthetic photography',
          order: 1,
          cover: first.id,
          archived: false,
        },
      }),
    );
    await json(
      request(staff + '/bulk', {
        ids: [first.id, second.id],
        action: 'add',
        collection: album._id,
      }),
    );
    assert.equal(
      (await json(request(staff + '/photos?collection=' + album._id))).items
        .length,
      2,
    );
    await json(
      request(staff + '/bulk', {
        ids: [second.id],
        action: 'remove',
        collection: album._id,
      }),
    );
    const cropped = await json(
      request(staff + '/photos/' + first.id + '/crop', {
        revision: 2,
        version: first.version,
        crop: {
          ...full,
          width: 0.7,
          height: 0.8,
          focusX: 0.35,
          focusY: 0.4,
          slot: 'desktop-hero',
        },
      }),
      201,
    );
    const mobile = await json(
      request(staff + '/photos/' + first.id + '/crop', {
        revision: 3,
        version: first.version,
        crop: {
          ...full,
          width: 0.5,
          height: 1,
          x: 0.25,
          focusX: 0.6,
          slot: 'mobile-hero',
        },
      }),
      201,
    );
    const photo = await json(request(staff + '/photos/' + first.id));
    assert.equal(photo.photo.current, first.version);
    assert.equal(
      photo.versions.find(
        (version: { id: string }) => version.id === mobile.version,
      ).composition.focusX,
      0.6,
    );
    const asset = '/api/editorial-media/' + cropped.version + '/webp/240';
    assert.equal((await fetch(service.base + asset)).status, 404);
    assert.equal(
      (await request(staff + '/preview/' + cropped.version + '/composition'))
        .status,
      200,
    );
    const previewManifest = await json(
      request(staff + '/preview/' + cropped.version + '/manifest'),
    );
    assert.equal(previewManifest.composition.focusX, 0.35);
    const previewVariant = previewManifest.variants.find(
      ({ format }: { format: string }) => format === 'avif',
    );
    const previewBytes = await fetch(service.base + previewVariant.url, {
      headers: { cookie: owner },
    });
    assert.equal(previewBytes.status, 200);
    assert.equal(
      previewBytes.headers.get('cache-control'),
      'private, no-store',
    );
    assert.equal((await fetch(service.base + previewVariant.url)).status, 401);
    assert.equal(
      (
        await fetch(
          service.base + staff + '/preview/' + cropped.version + '/composition',
        )
      ).status,
      401,
    );
    const body = {
      title: 'Home',
      heading: 'Home photography',
      seo: { title: 'Home', description: 'Photography from the fixture.' },
      sections: [
        {
          type: 'hero',
          key: 'opening',
          order: 0,
          visible: true,
          heading: 'Wedding photo',
          links: [],
          media: [
            {
              source: 'editorial',
              id: cropped.version,
              alt: '',
            },
            {
              source: 'editorial',
              id: mobile.version,
              alt: 'Wedding portrait',
            },
          ],
        },
      ],
    };
    const draft = await cmd({
      action: 'create',
      kind: 'home',
      slug: 'home',
      name: 'Home',
      body,
    });
    const missingAlt = await cmd(
      {
        action: 'prepare',
        include: [{ id: draft.id, revision: draft.revision }],
        remove: [],
      },
      422,
    );
    assert.equal(missingAlt.code, 'MISSING_MEDIA_ALT');
    body.sections[0].media[0].alt = 'A wedding scene';
    const row = await cmd({
      action: 'save',
      id: draft.id,
      revision: draft.revision,
      name: 'Home',
      body,
    });
    const prepared = await cmd({
      action: 'prepare',
      include: [{ id: row.id, revision: row.revision }],
      remove: [],
    });
    assert.equal((await fetch(service.base + asset)).status, 404);
    const artifact = await json(
      request(cms + '/releases/' + prepared.id + '/local-artifact'),
    );
    assert.equal(
      (
        await cmd({
          action: 'activate-local',
          release: prepared.id,
          artifact: artifact.artifact,
        })
      ).status,
      'activated-local',
    );
    const delivery = await fetch(service.base + asset);
    assert.equal(delivery.status, 200);
    assert.equal(delivery.headers.get('cache-control'), 'no-store');
    assert.equal(
      (await sharp(Buffer.from(await delivery.arrayBuffer())).metadata()).exif,
      undefined,
    );
    const snapshot = await json(
      fetch(service.base + '/api/website/page?path=%2F'),
    );
    assert.equal(snapshot.page.assets.length, 2);
    assert.ok(
      snapshot.page.assets.every(
        ({ variants }: { variants: unknown[] }) => variants.length > 1,
      ),
    );
    assert.equal(
      (await json(request(staff + '/photos/' + first.id))).usage.releaseCount,
      1,
    );

    const latest = await json(request(staff + '/photos/' + first.id));
    const replacementQuery =
      '?replace=' + first.id + '&revision=' + latest.photo.revision;
    const candidates = await Promise.all([image('#ba785b'), image('#ba784b')]);
    const attempts = await Promise.all(
      candidates.map((bytes) => upload(bytes, 'image/jpeg', replacementQuery)),
    );
    const committed = attempts.find(({ status }) => status === 201);
    assert.ok(committed);
    assert.equal(attempts.filter(({ status }) => status === 201).length, 1);
    assert.ok(attempts.some(({ status }) => status === 503 || status === 409));
    const replacement = await committed.json();
    await json(
      upload(await image('#a47351'), 'image/jpeg', replacementQuery),
      409,
    );
    const changed = await json(request(staff + '/photos/' + first.id));
    assert.equal(changed.photo.current, replacement.version);
    await json(
      request(staff + '/photos/' + first.id + '/change', {
        action: 'restore-version',
        revision: changed.photo.revision,
        version: first.version,
      }),
    );
    assert.equal(
      (await json(request(staff + '/photos/' + first.id))).photo.current,
      first.version,
    );
    assert.equal(
      (
        await fetch(service.base + asset, {
          method: 'DELETE',
          headers: { cookie: owner, Origin: service.base },
        })
      ).ok,
      false,
    );

    service.close();
    service = await start(db);
    owner = await login('owner');
    assert.equal((await fetch(service.base + asset)).status, 200);

    if (process.env.EDITORIAL_BACKUP_TEST === '1') {
      const out = await mkdtemp(resolve(tmpdir(), 'editorial-backup-'));
      const restored = mongo.db(
        'shree_restore_' + randomUUID().replaceAll('-', ''),
      );
      try {
        const dir = (name: string) => resolve(out, name);
        for (const folder of ['backups', 'scratch', 'documents'])
          await mkdir(dir(folder), { mode: 0o700 });
        await writeFile(dir('uri'), uri!, { mode: 0o600 });
        await writeFile(dir('key'), randomBytes(32).toString('hex'), {
          mode: 0o600,
        });
        const options = {
          PATH: process.env.PATH,
          SHREE_BACKUP_DESTINATION: dir('backups'),
          SHREE_BACKUP_SCRATCH: dir('scratch'),
          SHREE_BACKUP_DOCUMENTS: dir('documents'),
          SHREE_BACKUP_MONGO_URI_FILE: dir('uri'),
          SHREE_BACKUP_KEY_FILE: dir('key'),
          SHREE_BACKUP_MONGO_DB: db.databaseName,
          SHREE_BACKUP_WRITERS_STOPPED: 'yes',
          SHREE_RESTORE_MONGO_URI: uri,
          SHREE_RESTORE_MONGO_DB: restored.databaseName,
          SHREE_RESTORE_OUTPUT: dir('restored'),
        };
        const run = (mode: string, extra = {}) =>
          JSON.parse(
            execFileSync(process.execPath, ['scripts/backup.mjs', mode], {
              env: { ...options, ...extra },
              encoding: 'utf8',
              timeout: 60000,
            }),
          );
        const backup = run('backup');
        run('restore-rehearsal', {
          SHREE_RESTORE_ARCHIVE: resolve(dir('backups'), backup.archive),
        });
        const restoredService = await start(restored);
        assert.deepEqual(
          await json(
            fetch(restoredService.base + '/api/website/page?path=%2F'),
          ),
          snapshot,
        );
        assert.equal((await fetch(restoredService.base + asset)).status, 200);
        assert.equal(
          (
            await fetch(
              restoredService.base +
                '/api/editorial-media/' +
                second.version +
                '/webp/240',
            )
          ).status,
          404,
        );
        assert.equal(await mediaStore(restored).originals.countDocuments(), 3);
        restoredService.close();
      } finally {
        await restored.dropDatabase();
        await rm(out, { recursive: true, force: true });
      }
    }
    const saved = await json(request(staff + '/photos/' + first.id));
    await json(
      request(staff + '/photos/' + first.id + '/change', {
        action: 'withdraw',
        revision: saved.photo.revision,
      }),
    );
    assert.equal((await fetch(service.base + asset)).status, 404);
    assert.equal(
      (await request(staff + '/preview/' + cropped.version + '/composition'))
        .status,
      404,
    );
    await cmd({ action: 'prepare-rollback', release: prepared.id }, 422);

    const media = mediaStore(db),
      stamp = new Date();
    await media.photos.insertMany(
      Array.from({ length: 1000 }, (_, i) => ({
        _id: randomUUID(),
        revision: 1,
        current: second.version,
        title: 'Catalogue photograph ' + String(i).padStart(4, '0'),
        filename: 'Synthetic fixture',
        alt: 'Photograph',
        caption: '',
        credit: '',
        decorative: false,
        status: 'active',
        createdAt: stamp,
        updatedAt: stamp,
        collections: i % 2 ? [album._id] : [],
      })),
    );
    const startTime = performance.now(),
      startCount = commands.length;
    const catalogue = await json(
      request(staff + '/photos?limit=24&q=Catalogue'),
    );
    assert.equal(catalogue.items.length, 24);
    assert.ok(catalogue.next);
    t.diagnostic(
      JSON.stringify({
        operation: 'catalogue',
        records: 1000,
        ms: performance.now() - startTime,
        dbCommands: commands.length - startCount,
        bytes: Buffer.byteLength(JSON.stringify(catalogue)),
      }),
    );
    const next = await json(
      request(staff + '/photos?limit=24&q=Catalogue&after=' + catalogue.next),
    );
    assert.ok(
      next.items.every(
        ({ id }: { id: string }) =>
          !catalogue.items.some((item: { id: string }) => item.id === id),
      ),
    );
    assert.equal(
      (await json(request(staff + '/photos?q=0999'))).items.length,
      1,
    );
  },
);
