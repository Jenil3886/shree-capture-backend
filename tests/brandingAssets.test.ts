/* global document, innerWidth */
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { issue } from '../server/modules/workspace/workspaceActions.js';
import test from 'node:test';
import sharp from 'sharp';
import express from 'express';
import { MongoClient } from 'mongodb';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { mountHostedFrontends } from './frontendFixture.js';
import { createApp } from '../server/app.js';
import { hashPassword } from '../server/modules/auth/password.js';
import { normalizeBrandingImage } from '../server/modules/settings/brandingAssets.js';
import { blankWorkspace } from '../server/modules/workspace/workspaceCommands.js';

const sample = (background: string) =>
  sharp({
    create: { width: 120, height: 50, channels: 4, background },
  })
    .png()
    .toBuffer();

test('branding image decoding validates declared format and preserves transparency', async () => {
  const image = await sample('#d3a25450');
  const output = await normalizeBrandingImage(image, 'image/png');
  assert.equal(output.width, 120);
  assert.equal(output.height, 50);
  assert.equal((await sharp(output.delivery).metadata()).hasAlpha, true);
  await assert.rejects(normalizeBrandingImage(image, 'image/jpeg'));
  await assert.rejects(
    normalizeBrandingImage(Buffer.from('<svg/>'), 'image/svg+xml'),
  );
});

test(
  'Owner activates immutable branding, unpublished content stays private, and conflicts cannot promote it',
  {
    skip: !process.env.IAM_TEST_MONGODB_URI,
  },
  async (t) => {
    const client = await MongoClient.connect(process.env.IAM_TEST_MONGODB_URI!);
    const db = client.db('brand_test_' + randomUUID().replaceAll('-', ''));
    const server = createServer();
    t.after(async () => {
      server.closeAllConnections();
      server.close();
      await db.dropDatabase();
      await client.close();
    });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const origin =
      'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const password = 'Fixture-branding-only-24!';
    for (const role of ['owner', 'manager']) {
      const email = role + '@example.test';
      await db.collection('users').insertOne({
        _id: email,
        emailNormalized: email,
        name: 'Fixture ' + role,
        role,
        status: 'active',
        revision: 1,
        createdAt: new Date(),
        passwordHash: await hashPassword(password),
      });
    }
    await db.collection('workspaceData').insertOne({
      _id: 'studio',
      revision: 1,
      data: blankWorkspace(),
      replays: [],
    });
    const app = await createApp({
      db,
      auth: { origin, studioOrigin: origin, secure: false, sameSite: 'lax' },
      workspaceAccess: { adminEmails: new Set(['owner@example.test']) },
    });
    const studioRoot = process.env.STUDIO_TEST_ROOT;
    const executablePath = process.env.STUDIO_TEST_CHROME;
    const gateway = express();
    gateway.use((req, res, next) =>
      req.path.startsWith('/api/') ? app(req, res, next) : next(),
    );
    if (studioRoot && executablePath)
      mountHostedFrontends(gateway, {
        studio: resolve(studioRoot, 'dist'),
        portfolio: resolve(studioRoot, 'dist'),
      });
    server.on('request', gateway);
    t.after(() => {
      app.emit('shutdown');
    });
    const request = (path: string, init?: RequestInit) =>
      fetch(origin + '/api' + path, init);
    async function login(role: string) {
      const response = await request('/workspace/login', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: role + '@example.test', password }),
      });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie')!.split(';')[0];
    }
    const owner = await login('owner');
    const manager = await login('manager');
    async function upload(cookie: string, color: string) {
      const form = new FormData();
      form.set(
        'image',
        new Blob([new Uint8Array(await sample(color))], { type: 'image/png' }),
        'fixture.png',
      );
      return request('/branding', {
        method: 'POST',
        headers: { Origin: origin, cookie },
        body: form,
      });
    }
    assert.equal((await upload(manager, '#aaa')).status, 403);
    assert.equal(
      (await request('/branding', { headers: { cookie: manager } })).status,
      403,
    );
    const first = await upload(owner, '#ffaa0055');
    assert.equal(first.status, 201, await first.clone().text());
    const id = (await first.json())._id;
    const path = '/branding/assets/' + id;
    assert.equal((await request(path)).status, 401);
    assert.equal(
      (await request(path, { headers: { cookie: manager } })).status,
      404,
    );
    const before = Buffer.from(
      await (await request(path, { headers: { cookie: owner } })).arrayBuffer(),
    );
    const inventory = await request('/workspace/operations/inventory', {
      headers: { cookie: owner },
    }).then((r) => r.json());
    async function save(revision: number, logo?: string) {
      return request('/workspace/commands?response=receipt', {
        method: 'POST',
        headers: {
          Origin: origin,
          cookie: owner,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          revision,
          requestId: randomUUID(),
          command: {
            type: 'settings.save',
            settings: {
              ...inventory.data.settings,
              quotationValidityDays:
                inventory.data.settings.quotationValidityDays ?? undefined,
              businessProfile: { branding: { logo } },
            },
          },
        }),
      });
    }
    const saved = await save(inventory.revision, '/api' + path);
    assert.equal(saved.status, 200, await saved.clone().text());
    const publicBrand = await request('/enquiries/contact').then((r) =>
      r.json(),
    );
    assert.equal(publicBrand.logo, '/api' + path);
    const published = await request(path);
    assert.match(published.headers.get('cache-control') ?? '', /immutable/);
    assert.deepEqual(Buffer.from(await published.arrayBuffer()), before);
    const second = await upload(owner, '#0000ff80');
    assert.equal(second.status, 201);
    const newPath = '/branding/assets/' + (await second.json())._id;
    assert.equal(
      (await save(inventory.revision, '/api' + newPath)).status,
      409,
    );
    assert.equal((await request(newPath)).status, 401);
    const third = await upload(owner, '#00880080');
    assert.equal(third.status, 201);
    const thirdPath = '/branding/assets/' + (await third.json())._id;
    const revision = (await saved.json()).revision;
    const competitors = [
      { path: newPath, response: save(revision, '/api' + newPath) },
      { path: thirdPath, response: save(revision, '/api' + thirdPath) },
    ];
    const results = await Promise.all(
      competitors.map(async ({ path, response }) => ({
        path,
        status: (await response).status,
      })),
    );
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
    for (const { path, status } of results)
      assert.equal((await request(path)).status, status === 200 ? 200 : 401);
    const activePath = results.find(({ status }) => status === 200)!.path;
    assert.deepEqual(
      Buffer.from(await (await request(path)).arrayBuffer()),
      before,
    );
    assert.equal(
      (
        await request('/branding/' + id + '/discard', {
          method: 'POST',
          headers: { Origin: origin, cookie: owner },
        })
      ).status,
      409,
    );
    if (studioRoot && executablePath) {
      const requireStudio = createRequire(resolve(studioRoot, 'package.json'));
      const { chromium } = requireStudio('playwright-core');
      const browser = await chromium.launch({ executablePath });
      try {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        const separator = owner.indexOf('=');
        await context.addCookies([
          {
            name: owner.slice(0, separator),
            value: owner.slice(separator + 1),
            url: origin,
          },
        ]);
        const page = await context.newPage();
        await page.goto(origin + '/settings/branding');
        await page
          .getByRole('heading', { name: 'Branding', exact: true })
          .waitFor();
        const output = process.env.BRANDING_TEST_ARTIFACTS;
        for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920]) {
          await page.setViewportSize({
            width,
            height: width === 430 ? 320 : 900,
          });
          assert.equal(
            await page.evaluate(
              () => document.documentElement.scrollWidth - innerWidth,
            ),
            0,
          );
          if (output && [390, 768, 1440].includes(width)) {
            await page.screenshot({
              path: resolve(output, 'branding-' + width + '.png'),
              fullPage: true,
            });
          }
        }
        const png = await sample('#44559955');
        await page
          .getByLabel('Choose image for Primary business logo', { exact: true })
          .setInputFiles({
            name: 'new-fixture.png',
            mimeType: 'image/png',
            buffer: png,
          });
        await page.getByRole('button', { name: 'Upload to preview' }).click();
        await page
          .getByText(/Unsaved changes/)
          .first()
          .waitFor();
        const saving = page.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            r.url().includes('/workspace/commands'),
        );
        await page
          .getByRole('button', { name: 'Save Branding', exact: true })
          .click();
        assert.equal((await saving).status(), 200);
        const active = await request('/enquiries/contact').then((r) =>
          r.json(),
        );
        assert.notEqual(active.logo, '/api' + activePath);
        assert.equal((await fetch(origin + active.logo)).status, 200);
      } finally {
        await browser.close();
      }
    }
    const fixture = blankWorkspace();
    const receipt = {
      kind: 'Payment Receipt' as const,
      client: {
        id: 'fixture',
        name: 'Fixture',
        phone: '',
        address: '',
        couple: '',
      },
      date: '2030-01-01',
      events: [],
      deliverables: [],
      total: 500,
      received: 500,
      rows: [],
      note: '',
    };
    fixture.settings.businessProfile = {
      branding: {
        documentLogo: '/api' + path,
        watermark: '/api' + path,
        watermarkOpacity: 0.08,
      },
    };
    const archived = issue(fixture, receipt, 'RCP-FIXTURE-1');
    fixture.documents.push(archived);
    fixture.settings.businessProfile.branding = {
      documentLogo: '/api' + activePath,
    };
    assert.equal(
      issue(fixture, receipt, 'RCP-FIXTURE-2').brand?.logo,
      '/api' + activePath,
    );
    assert.equal(archived.brand?.logo, '/api' + path);
    await db
      .collection('workspaceData')
      .updateOne(
        { _id: 'studio' },
        { $set: { 'data.documents': fixture.documents } },
      );
    if (process.env.BRANDING_TEST_BACKUP === '1') {
      const scratch = await mkdtemp(resolve(tmpdir(), 'branding-archive-'));
      const restoredName = 'shree_restore_' + randomUUID().replaceAll('-', '');
      t.after(async () => {
        await rm(scratch, { recursive: true, force: true });
      });
      const backup = resolve(scratch, 'backup');
      const work = resolve(scratch, 'scratch');
      const documents = resolve(scratch, 'documents');
      await Promise.all(
        [backup, work, documents].map((dir) => mkdir(dir, { mode: 0o700 })),
      );
      const key = resolve(scratch, 'key');
      const uri = resolve(scratch, 'uri');
      await writeFile(key, randomBytes(32).toString('hex'), { mode: 0o600 });
      await writeFile(uri, process.env.IAM_TEST_MONGODB_URI!, { mode: 0o600 });
      const environment = {
        PATH: process.env.PATH,
        SHREE_BACKUP_KEY_FILE: key,
        SHREE_BACKUP_SCRATCH: work,
        SHREE_BACKUP_DESTINATION: backup,
        SHREE_BACKUP_DOCUMENTS: documents,
        SHREE_BACKUP_MONGO_URI_FILE: uri,
        SHREE_BACKUP_MONGO_DB: db.databaseName,
        SHREE_BACKUP_WRITERS_STOPPED: 'yes',
        SHREE_RESTORE_MONGO_URI: process.env.IAM_TEST_MONGODB_URI,
        SHREE_RESTORE_MONGO_DB: restoredName,
        SHREE_RESTORE_OUTPUT: resolve(scratch, 'restored-documents'),
      };
      const run = (mode: string, extra = {}) =>
        JSON.parse(
          execFileSync(process.execPath, ['scripts/backup.mjs', mode], {
            env: { ...environment, ...extra },
            encoding: 'utf8',
            timeout: 60_000,
            stdio: ['ignore', 'pipe', 'pipe'],
          }),
        );
      try {
        const backupResult = run('backup');
        run('restore-rehearsal', {
          SHREE_RESTORE_ARCHIVE: resolve(backup, backupResult.archive),
        });
        const restored = client.db(restoredName);
        const restoredAsset = await restored
          .collection('brandingAssets')
          .findOne({ _id: id });
        assert.deepEqual(Buffer.from(restoredAsset!.delivery.buffer), before);
        const record = await restored
          .collection('workspaceData')
          .findOne({ _id: 'studio' });
        assert.equal(record?.data.documents[0].brand.logo, '/api' + path);
      } finally {
        await client.db(restoredName).dropDatabase();
      }
    }
  },
);
