import { randomUUID } from 'node:crypto';
import { access, constants, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from 'mongodb';
import assert from 'node:assert/strict';
import { studioCollections } from '../../../database/database.js';
import { jobs, transition, type Stage, type Source } from './jobs.js';
import { execute, inputFor } from './build.js';
import { validate } from './validate.js';
import { authorized, type Activation } from './activation.js';
import { LocalStore, type ArtifactStore } from './storage.js';

export interface WorkerOptions {
  db: Db;
  root: string;
  source: string;
  pin: Source;
  dependencies: string;
  store: ArtifactStore;
  provider: Activation;
}
export async function workOnce(options: WorkerOptions) {
  assert.equal(options.pin.environment, 'local-noindex');
  const { db, provider, store } = options;
  const c = jobs(db),
    studio = studioCollections(db);
  const lease = randomUUID(),
    expires = () => new Date(Date.now() + 30000);
  // The initial claim and the transition to building are separate writes.
  // A second worker must respect a live lease even while the stage is queued.
  const job = await c.findOneAndUpdate(
    {
      locked: true,
      'source.environment': 'local-noindex',
      $or: [
        { stage: 'queued', lease: { $exists: false } },
        { until: { $lte: new Date() } },
      ],
    },
    {
      $set: { lease, until: expires(), heartbeat: new Date() },
      $inc: { attempt: 1 },
    },
    { returnDocument: 'after' },
  );
  if (!job) return false;
  const controller = new AbortController();
  const match = () => ({
    _id: job._id,
    locked: true,
    lease,
    until: { $gt: new Date() },
  });
  const beat = setInterval(() => {
    void c
      .updateOne(match(), { $set: { until: expires(), heartbeat: new Date() } })
      .then(
        (r) => {
          if (!r.matchedCount) controller.abort();
        },
        () => controller.abort(),
      );
  }, 3000);
  let temp: string | undefined;
  const move = async (stage: Stage, reason?: string) => {
    const change = transition(stage, 'worker', reason);
    const fields =
      stage === 'ready'
        ? {
            folder: job.folder,
            artifact: job.artifact,
            routes: job.routes,
            bytes: job.bytes,
          }
        : {};
    const result = await c.updateOne(match(), {
      ...change,
      $set: {
        ...change.$set,
        ...fields,
        ...(stage === 'reconcile'
          ? { until: new Date(Date.now() + 10000) }
          : {}),
      },
      $push: { events: { $each: [change.$push.events], $slice: -80 } },
    });
    assert(result.matchedCount);
    job.stage = stage;
    console.info(
      JSON.stringify({
        event: 'publisher',
        job: job._id,
        attempt: job.attempt,
        stage,
        at: Date.now(),
        reason,
      }),
    );
  };
  let uncertain = ['activating', 'reconcile'].includes(job.stage);
  try {
    if (uncertain) {
      const active = await provider.current();
      if (active === job.release) {
        await provider.verify(job, await store.check(job));
        await move('verified');
        return true;
      }
      if (active !== job.previous) {
        await move(
          'reconcile',
          'Unexpected provider release. Inspect before continuing.',
        );
        return true;
      }
      // The local transactional pointer is authoritative. Never reissue an external deployment blindly.
      await move(
        'failed',
        'The previous website is still selected. Review and retry.',
      );
      return true;
    }
    assert(
      job.attempt <= 5 &&
        job.source.tree === options.pin.tree &&
        job.source.revision === options.pin.revision,
    );
    await move('building');
    const { entries, brand, history } = await db.client.withSession((s) =>
      s.withTransaction(() => authorized(db, studio, job, s)),
    );
    const input = inputFor(job, entries, brand);
    temp = await mkdtemp(join(options.root, '.work-'));
    await execute(
      job,
      input,
      temp,
      options.source,
      options.dependencies,
      controller.signal,
    );
    await move('validating');
    const manifest = await validate(temp, job, input, history);
    job.folder = lease;
    job.routes = manifest.routes.length;
    job.bytes = manifest.bytes;
    job.artifact = await store.save(temp, lease, manifest);
    temp = undefined;
    await move('ready');
    await store.check(job);
    await move('activating');
    uncertain = true;
    await provider.activate(job, manifest);
    await provider.verify(job, manifest);
    await move('verified');
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'publisher.error',
        stage: job.stage,
        kind: error instanceof Error ? error.name : 'unknown',
      }),
    );
    if (uncertain)
      await move(
        'reconcile',
        'Checking the serving pointer before any further publication.',
      );
    else
      await move(
        'failed',
        job.stage === 'validating' || job.stage === 'ready'
          ? 'Artifact checks failed. Review links, media and SEO.'
          : 'Check the prepared revision, access and build source before retrying.',
      );
  } finally {
    clearInterval(beat);
    if (temp) await rm(temp, { recursive: true, force: true });
  }
  return true;
}

export async function runWorker(options: WorkerOptions, stop: AbortSignal) {
  const { setTimeout: wait } = await import('node:timers/promises');
  // Drain a claimed job on shutdown. Abrupt process loss uses lease recovery.
  async function heartbeat() {
    const storage =
      options.store instanceof LocalStore
        ? await access(
            options.store.root,
            constants.R_OK | constants.W_OK,
          ).then(
            () => true,
            () => false,
          )
        : null;
    await options.db
      .collection<{ _id: string; at: Date; storage: boolean | null }>(
        'websitePublisherHealth',
      )
      .updateOne(
        { _id: 'local' },
        { $set: { at: new Date(), storage } },
        { upsert: true },
      );
  }
  const tick = () =>
    heartbeat().catch(() => console.warn('publisher.heartbeat unavailable'));
  const timer = setInterval(tick, 10000);
  void tick();
  try {
    while (!stop.aborted) {
      let delay = 1000;
      try {
        if (await workOnce(options)) delay = 50;
      } catch (error) {
        console.warn(
          JSON.stringify({
            event: 'publisher.poll',
            kind: error instanceof Error ? error.name : 'unknown',
          }),
        );
        delay = 5000;
      }
      await wait(delay);
    }
  } finally {
    clearInterval(timer);
  }
}
