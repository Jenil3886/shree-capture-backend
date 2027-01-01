import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pilot,
  retentionReview,
} from '../server/modules/website/publishing/pilot.js';
import gateway from '../server/modules/website/publishing/gateway.js';
import type { Job } from '../server/modules/website/publishing/jobs.js';
test('pilot dispatch exposes only a reservation and binds grants to the protected workflow and intent', async (t) => {
  const policy = {
    repository: 'owner/runner',
    repositoryId: '12',
    dispatcherId: '44',
    workflowSha: 'a'.repeat(40),
  };
  const id = 'b'.repeat(64),
    used = new Set<string>();
  let event = 'pull_request';
  const env = {
    NODE_ENV: 'production',
    PUBLISH_ENABLED: '1',
    PUBLISH_TARGET: 'staging',
  };
  const client = pilot(env, policy, {
    reserve: async () => true,
    verify: async (_, aud) => ({
      iss: 'https://token.actions.githubusercontent.com',
      aud,
      repository_id: '12',
      repository: policy.repository,
      actor_id: '44',
      event_name: event,
      ref: 'refs/heads/staging',
      ref_protected: 'true',
      workflow_ref:
        'owner/runner/.github/workflows/publish-staging.yml@refs/heads/staging',
      workflow_sha: policy.workflowSha,
      sha: policy.workflowSha,
      environment: 'staging',
      runner_environment: 'github-hosted',
      run_attempt: '1',
      run_id: '2',
      jti: 'one',
      exp: Date.now() / 1000 + 300,
    }),
    consume: async (_ticket, _run, jti, _intent, hash) => {
      assert.equal(hash.length, 64);
      if (used.has(jti)) return false;
      used.add(jti);
      return true;
    },
  });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(
      url,
      'https://api.github.com/repos/owner/runner/actions/workflows/publish-staging.yml/dispatches',
    );
    const body = JSON.parse(String(init.body));
    assert.deepEqual(body, {
      ref: 'staging',
      inputs: { ticket: body.inputs.ticket },
    });
    return new Response(null, { status: 204 });
  });
  const ticket = {
    id,
    jobId: 'job',
    lease: 'lease',
    envelopeDigest: id,
    expires: Date.now() + 90000,
  };
  const job = {
    _id: 'job',
    source: { environment: 'staging-noindex' },
    stage: 'building',
    locked: true,
    lease: 'lease',
    until: new Date(ticket.expires),
  } as Job;
  assert.match(await client.dispatch(job, id, 'test-only'), /^[a-f0-9]{64}$/);
  await assert.rejects(client.grant(ticket, 'mock', 'read-envelope'));
  event = 'workflow_dispatch';
  await assert.rejects(
    client.grant({ ...ticket, expires: 0 }, 'mock', 'read-envelope'),
  );
  const grant = await client.grant(ticket, 'mock', 'read-envelope');
  assert(grant.expires <= Date.now() + 60000);
  await assert.rejects(client.grant(ticket, 'mock', 'read-envelope'));
});
test('retention review preserves active and protected hashes and never mutates inventory', () => {
  const rows = Array.from({ length: 32 }, (_, i) => ({
    hash: i.toString(16).padStart(64, '0'),
    verifiedAt: i + 1,
  }));
  assert.deepEqual(retentionReview(rows, new Set([rows[0].hash]), Date.now()), [
    rows[1].hash,
  ]);
  assert.equal(rows.length, 32);
});
test('gateway rejects unlisted subroutes even inside public API families', async (t) => {
  const spy = t.mock.method(globalThis, 'fetch', async () => new Response());
  for (const path of [
    'photos/admin',
    'packages/internal',
    'branding/assets',
    'editorial-media/private',
    'website/preview',
  ]) {
    const res = await gateway.fetch(
      new Request('https://staging-test.invalid/api/' + path),
      {
        PUBLISH_TARGET: 'staging',
        STAGING_HOST: 'staging-test.invalid',
        SERVE_ENABLED: '1',
        STAGING_ARCHIVE: { get: async () => null },
      },
    );
    assert.equal(res.status, 403);
  }
  assert.equal(spy.mock.callCount(), 0);
});
