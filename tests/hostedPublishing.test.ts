import assert from 'node:assert/strict';
import test from 'node:test';
import gateway from '../server/modules/website/publishing/gateway.js';
import { stagingOnly } from '../server/modules/website/publishing/hostedBuild.js';
import { envelopeFor } from '../server/modules/website/publishing/broker.js';
import type { Job } from '../server/modules/website/publishing/jobs.js';
const settings = {
  PUBLISH_TARGET: 'staging',
  PUBLISH_ENABLED: '1',
  NODE_ENV: 'production',
};
const env = {
  STAGING_HOST: 'staging-site.invalid',
  STAGING_ARCHIVE: { get: async () => null },
  PUBLISH_TARGET: 'staging',
  SERVE_ENABLED: '1',
};
const base = 'https://' + env.STAGING_HOST;
test('Production, default, test, unleased and database-connected build contexts fail closed', () => {
  for (const value of [
    {},
    { ...settings, PUBLISH_TARGET: 'production' },
    { ...settings, NODE_ENV: 'test' },
    { ...settings, MONGO_URI: 'forbidden' },
    { ...settings, CMS_FIXTURE_PORT: '1234' },
  ])
    assert.throws(() => stagingOnly(value));
  assert.throws(() =>
    envelopeFor(
      { locked: false } as Job,
      { history: [], entries: [], brand: {} },
      settings,
    ),
  );
});
test('Gateway rejects unknown hosts, non-staging, disabled, absent releases and private control paths', async () => {
  for (const config of [
    { ...env, PUBLISH_TARGET: 'production' },
    { ...env, SERVE_ENABLED: '0' },
    { ...env, STAGING_HOST: 'other.invalid' },
    env,
  ])
    assert.equal((await gateway.fetch(new Request(base), config)).status, 503);
  for (const path of [
    '/api/workspace/session',
    '/api/studio/login',
    '/api/photos/%2Fprivate',
    '/api/enquiries',
  ])
    assert.equal(
      (await gateway.fetch(new Request(base + path), env)).status,
      403,
    );
});
test('Public PDF proxy keeps the download disposition, drops credentials and prevents cross-origin writes', async (t) => {
  const forwarded = t.mock.method(
    globalThis,
    'fetch',
    async (url: string, init: RequestInit) => {
      assert.equal(
        url,
        'https://shree-capture-api.onrender.com/api/packages/category/one/pdf?download=1',
      );
      assert.equal(new Headers(init.headers).get('cookie'), null);
      assert.equal(new Headers(init.headers).get('authorization'), null);
      return new Response('fixture', {
        headers: {
          'Set-Cookie': 'private',
          'Content-Disposition': 'attachment',
          'Content-Type': 'application/pdf',
        },
      });
    },
  );
  const result = await gateway.fetch(
    new Request(base + '/api/packages/category/one/pdf?download=1', {
      headers: { Cookie: 'private', Authorization: 'private' },
    }),
    env,
  );
  assert.equal(result.headers.get('content-disposition'), 'attachment');
  assert.equal(result.headers.get('set-cookie'), null);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(
    (
      await gateway.fetch(
        new Request(base + '/api/enquiries', {
          method: 'POST',
          headers: { Origin: 'https://other.invalid' },
        }),
        env,
      )
    ).status,
    403,
  );
  assert.equal(forwarded.mock.callCount(), 1);
});
