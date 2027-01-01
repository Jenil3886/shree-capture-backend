import type { Db, ClientSession } from 'mongodb';
import type { StudioCollections } from '../../../database/database.js';
import { websiteRepository } from '../repository.js';
import { websiteCollections } from '../storage.js';
import { digest, releaseManifest } from '../publication.js';
import { mediaOf } from '../content.js';
import { resolveMedia } from '../media.js';
import { jobs, approval, identity, type Job } from './jobs.js';
import { documentPath } from './validate.js';
import { sha, type Manifest } from './storage.js';
import assert from 'node:assert/strict';

export interface Activation {
  current(): Promise<string | null>;
  activate(job: Job, manifest: Manifest): Promise<void>;
  verify(job: Job, manifest: Manifest): Promise<void>;
}
export async function authorized(
  db: Db,
  studio: StudioCollections,
  job: Job,
  session: ClientSession,
) {
  const owner = await studio.users.findOne(
    {
      emailNormalized: job.actor,
      role: 'owner',
      revision: job.account,
      status: { $nin: ['suspended', 'deactivated'] },
    },
    { session, projection: { _id: 1 } },
  );
  assert(owner, 'Approval expired');
  const cms = websiteCollections(db);
  const release = await cms.releases.findOne(
    { _id: job.release, status: 'prepared' },
    { session },
  );
  const state = await cms.state.findOne({ _id: 'website' }, { session });
  assert(
    release &&
      release.checksum === job.checksum &&
      release.previous === (state?.active ?? null) &&
      release.epoch === (state?.epoch ?? 0),
    'Stale approval',
  );
  const brand = await identity(studio, session);
  assert(
    approval(release.checksum, release.history, brand, job.source) ===
      job.approval,
  );
  const entries = await cms.entries
    .find({ releaseId: job.release }, { session })
    .limit(101)
    .toArray();
  assert(entries.length === release.contentCount && entries.length <= 100);
  const media = await resolveMedia(
    db,
    entries.flatMap((r) => mediaOf(r.body)),
    session,
    true,
  );
  assert(!media.unavailable);
  return { entries, brand, history: release.history ?? [] };
}
export function localActivation(
  db: Db,
  studio: StudioCollections,
  origin: string,
): Activation {
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin));
  return {
    async current() {
      return (
        (await websiteCollections(db).state.findOne({ _id: 'website' }))
          ?.active ?? null
      );
    },
    async activate(job, manifest) {
      const repo = websiteRepository(db, studio, {
        async verify(entries, checksum, artifact) {
          return (
            artifact === digest(manifest) &&
            checksum === digest(releaseManifest(entries)) &&
            checksum === job.checksum
          );
        },
      });
      const result = await repo.mutate(
        job._id,
        {
          action: 'activate-local',
          release: job.release,
          artifact: job.artifact!,
        },
        async (session) => {
          const fence = await jobs(db).updateOne(
            {
              _id: job._id,
              lease: job.lease,
              stage: 'activating',
              until: { $gt: new Date() },
              artifact: job.artifact,
            },
            { $set: { heartbeat: new Date() } },
            { session },
          );
          assert(fence.matchedCount);
          await authorized(db, studio, job, session);
          return { role: 'owner', email: job.actor };
        },
      );
      assert('status' in result && result.status === 'activated-local');
    },
    async verify(job, manifest) {
      const request = (path: string) =>
        fetch(origin + path, {
          redirect: 'manual',
          cache: 'no-store',
          signal: AbortSignal.timeout(4000),
        });
      const receipt = await request('/api/website/release');
      assert(receipt.ok && (await receipt.json()).id === job.release);
      for (const path of manifest.routes) {
        const response = await request(path);
        assert(
          response.ok &&
            response.headers.get('x-website-release') === job.release &&
            response.headers.get('x-robots-tag')?.includes('noindex'),
        );
        assert.equal(
          sha(Buffer.from(await response.arrayBuffer())),
          manifest.files[documentPath(path)],
        );
      }
      for (const rule of manifest.history) {
        const r = await request(rule.from);
        assert.equal(r.status, rule.to ? 308 : 410);
        if (rule.to) assert.equal(r.headers.get('location'), rule.to);
        await r.body?.cancel();
      }
    },
  };
}
