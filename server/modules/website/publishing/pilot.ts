import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { stagingOnly } from './hostedBuild.js';
import type { Job } from './jobs.js';

export interface RunnerPolicy {
  repository: string;
  repositoryId: string;
  workflowSha: string;
  dispatcherId: string;
}
export interface Ticket {
  id: string;
  jobId: string;
  lease: string;
  envelopeDigest: string;
  expires: number;
}
type Intent = 'read-envelope' | 'write-candidate';
type Claims = Record<string, unknown>;
export interface Authority {
  // Atomically check the current lease, account, epoch, approved inputs and withdrawals.
  reserve: (ticket: Ticket) => Promise<boolean>;
  // Use a trusted GitHub OIDC verifier with a fixed issuer, audience, JWKS and algorithm.
  verify: (jwt: string, audience: string) => Promise<Claims>;
  // Reauthorize, fence the run, consume jti and intent exactly once in one transaction.
  consume: (
    ticket: Ticket,
    runId: string,
    jti: string,
    intent: Intent,
    tokenHash: string,
    expires: number,
  ) => Promise<boolean>;
}
export function pilot(
  env: NodeJS.ProcessEnv,
  policy: RunnerPolicy,
  authority: Authority,
) {
  stagingOnly(env);
  assert(
    /^[\w-]+\/[\w-]+$/.test(policy.repository) &&
      /^\d+$/.test(policy.repositoryId) &&
      /^\d+$/.test(policy.dispatcherId) &&
      /^[a-f0-9]{40}$/.test(policy.workflowSha),
  );
  const workflow = 'publish-staging.yml',
    ref = 'refs/heads/staging';
  const audience = 'shree-staging:' + policy.repositoryId;
  return {
    async dispatch(
      job: Job,
      envelopeDigest: string,
      installationToken: string,
    ) {
      assert(
        job.source.environment === 'staging-noindex' &&
          job.stage === 'building' &&
          job.locked &&
          job.lease &&
          job.until &&
          job.until > new Date(),
      );
      assert(/^[a-f0-9]{64}$/.test(envelopeDigest) && installationToken);
      const ticket = {
        id: randomBytes(32).toString('hex'),
        jobId: job._id,
        lease: job.lease,
        envelopeDigest,
        expires: Date.now() + 600000,
      };
      assert(await authority.reserve(ticket));
      // A timeout leaves the reservation outstanding. Never dispatch twice on uncertainty.
      const response = await fetch(
        'https://api.github.com/repos/' +
          policy.repository +
          '/actions/workflows/' +
          workflow +
          '/dispatches',
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
          headers: {
            Authorization: 'Bearer ' + installationToken,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': '2026-03-10',
          },
          body: JSON.stringify({
            ref: 'staging',
            inputs: { ticket: ticket.id },
          }),
        },
      );
      await response.body?.cancel();
      assert([200, 204].includes(response.status), 'Dispatch not accepted');
      return ticket.id;
    },
    async grant(ticket: Ticket, jwt: string, intent: Intent) {
      assert(
        ['read-envelope', 'write-candidate'].includes(intent) &&
          /^[a-f0-9]{64}$/.test(ticket.id),
      );
      const aud = audience + ':' + ticket.id + ':' + intent;
      const claims = await authority.verify(jwt, aud);
      const now = Date.now();
      assert(ticket.expires > now && ticket.expires <= now + 600000);
      assert(
        claims.iss === 'https://token.actions.githubusercontent.com' &&
          claims.aud === aud &&
          claims.repository_id === policy.repositoryId &&
          claims.repository === policy.repository &&
          claims.actor_id === policy.dispatcherId &&
          claims.event_name === 'workflow_dispatch' &&
          claims.ref === ref &&
          claims.ref_protected === 'true' &&
          claims.workflow_ref ===
            policy.repository + '/.github/workflows/' + workflow + '@' + ref &&
          claims.workflow_sha === policy.workflowSha &&
          claims.sha === policy.workflowSha &&
          claims.environment === 'staging' &&
          claims.runner_environment === 'github-hosted' &&
          claims.run_attempt === '1' &&
          typeof claims.run_id === 'string' &&
          /^\d+$/.test(claims.run_id) &&
          typeof claims.jti === 'string' &&
          claims.jti &&
          typeof claims.exp === 'number' &&
          claims.exp * 1000 > now,
      );
      const expires = Math.min(now + 60000, ticket.expires, claims.exp * 1000);
      const secret = randomBytes(32).toString('hex');
      assert(
        await authority.consume(
          ticket,
          claims.run_id,
          claims.jti,
          intent,
          createHash('sha256').update(secret).digest('hex'),
          expires,
        ),
      );
      return { secret, expires };
    },
  };
}

// Produce review candidates only. Never delete anything automatically.
export function retentionReview(
  rows: { hash: string; verifiedAt: number }[],
  protectedHashes: Set<string>,
  now: number,
) {
  assert(protectedHashes.size > 0);
  return [...rows]
    .sort((a, b) => b.verifiedAt - a.verifiedAt)
    .slice(30)
    .filter(
      (row) =>
        /^[a-f0-9]{64}$/.test(row.hash) &&
        row.verifiedAt > 0 &&
        row.verifiedAt < now - 30 * 86400000 &&
        !protectedHashes.has(row.hash),
    )
    .map((row) => row.hash);
}
