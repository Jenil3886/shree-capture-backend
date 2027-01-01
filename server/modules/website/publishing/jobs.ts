import { randomUUID } from 'node:crypto';
import { MongoServerError, type Db, type ClientSession } from 'mongodb';
import { Router } from 'express';
import { z } from 'zod';
import type { StudioCollections } from '../../../database/database.js';
import {
  websiteActor,
  websiteAccess,
  websiteWriteActor,
} from '../authorization.js';
import { websiteCollections } from '../storage.js';
import { digest, WebsiteError } from '../publication.js';
import { publicBusinessContact } from '../../enquiries/businessContact.js';

export type Source = {
  revision: string;
  tree: string;
  lock: string;
  runtime: string;
  environment: 'local-noindex' | 'staging-noindex';
};
export type Stage =
  | 'queued'
  | 'building'
  | 'validating'
  | 'ready'
  | 'activating'
  | 'verified'
  | 'failed'
  | 'cancelled'
  | 'reconcile';
export interface Job {
  _id: string;
  release: string;
  actor: string;
  account: number;
  keys: string[];
  source: Source;
  checksum: string;
  approval: string;
  previous: string | null;
  createdAt: Date;
  updatedAt: Date;
  stage: Stage;
  attempt: number;
  locked: boolean;
  events: { stage: Stage; at: Date; actor: string; reason?: string }[];
  lease?: string;
  until?: Date;
  heartbeat?: Date;
  artifact?: string;
  folder?: string;
  routes?: number;
  bytes?: number;
  reason?: string;
}
export const jobs = (db: Db) => db.collection<Job>('websitePublishingJobs');
export async function initialize(db: Db) {
  const c = jobs(db);
  await c.createIndex(
    { locked: 1 },
    { unique: true, partialFilterExpression: { locked: true } },
  );
  await c.createIndex({ keys: 1 }, { unique: true });
  await c.createIndex({ release: 1 }, { unique: true });
  await c.createIndex({ createdAt: -1 });
}
export function transition(stage: Stage, actor: string, reason?: string) {
  const at = new Date();
  return {
    $set: {
      stage,
      updatedAt: at,
      reason: reason ?? '',
      locked: !['cancelled', 'failed', 'verified'].includes(stage),
    },
    $push: { events: { stage, actor, at, ...(reason && { reason }) } },
  };
}
export async function identity(
  store: StudioCollections,
  session?: ClientSession,
) {
  const source = await publicBusinessContact(store.workspaceData, session);
  return Object.fromEntries(
    Object.entries(source).filter(([key]) =>
      [
        'name',
        'foundingYear',
        'logo',
        'alternateLogo',
        'favicon',
        'icon',
        'tagline',
        'socialImage',
      ].includes(key),
    ),
  );
}
export const approval = (
  checksum: string,
  history: unknown,
  brand: object,
  source: Source,
) => digest([checksum, history ?? [], brand, source]);
const conflict = () =>
  new WebsiteError(
    409,
    'PUBLICATION_CONFLICT',
    'Check the active job and refresh the prepared release.',
  );
const request = z.strictObject({
  release: z.uuid(),
  key: z.uuid(),
  action: z.enum(['queue', 'cancel', 'retry']),
});
export function publishingRoutes(
  db: Db,
  studio: StudioCollections,
  origin: string,
  source: Source,
) {
  const router = Router(),
    c = jobs(db),
    cms = websiteCollections(db);
  router.use((_req, res, next) => {
    websiteAccess(websiteActor(res), 'owner');
    next();
  });
  router.get('/', async (_req, res) => {
    const items = await c
      .find(
        {},
        {
          projection: {
            keys: 0,
            lease: 0,
            account: 0,
            approval: 0,
            folder: 0,
            actor: 0,
            'events.actor': 0,
          },
        },
      )
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();
    const dateFor = async (
      stage: Stage,
      field: 'createdAt' | 'updatedAt',
      direction: 1 | -1,
    ) =>
      (
        await c.findOne(
          { stage },
          { sort: { [field]: direction }, projection: { [field]: 1 } },
        )
      )?.[field];
    const [pulse, queued, oldest, verified, failed, reconcile] =
      await Promise.all([
        db
          .collection<{ _id: string; at: Date; storage: boolean | null }>(
            'websitePublisherHealth',
          )
          .findOne({ _id: 'local' }),
        c.countDocuments({ stage: 'queued' }),
        dateFor('queued', 'createdAt', 1),
        dateFor('verified', 'updatedAt', -1),
        dateFor('failed', 'updatedAt', -1),
        c.countDocuments({ stage: 'reconcile' }),
      ]);
    const online = !!pulse && Date.now() - pulse.at.getTime() < 30000;
    res.json({
      health: {
        at: pulse?.at,
        online,
        storage: online ? pulse.storage : null,
        queued,
        oldest,
        verified,
        failed,
        reconcile,
      },
      items,
      active: (await cms.state.findOne({ _id: 'website' }))?.active ?? null,
    });
  });
  router.post('/', async (req, res) => {
    if (!origin || req.get('Origin') !== origin)
      throw new WebsiteError(403, 'CMS_ORIGIN', 'Use the authorized Studio.');
    const parsed = request.safeParse(req.body);
    if (!parsed.success)
      throw new WebsiteError(
        422,
        'INVALID_INPUT',
        'Check the publication request.',
      );
    const { action, release, key } = parsed.data;
    try {
      const result = await db.client.withSession((session) =>
        session.withTransaction(async () => {
          const actor = await websiteWriteActor(studio, res, session);
          websiteAccess(actor, 'owner');
          const prior = await c.findOne({ keys: key }, { session });
          if (prior) {
            if (
              prior.actor !== actor.email ||
              prior.release !== release ||
              !prior.keys.includes(key + action)
            )
              throw conflict();
            return prior._id;
          }
          const old = await c.findOne({ release }, { session });
          const keys = [key, key + action];
          if (action === 'cancel') {
            if (
              !old ||
              !['queued', 'building', 'validating', 'ready'].includes(old.stage)
            )
              throw conflict();
            const change = transition('cancelled', actor.email);
            await c.updateOne(
              { _id: old._id },
              { ...change, $push: { ...change.$push, keys: { $each: keys } } },
              { session },
            );
            return old._id;
          }
          if (old && action === 'queue') return old._id;
          const record = await cms.releases.findOne(
            { _id: release, status: 'prepared' },
            { session },
          );
          const state = await cms.state.findOne(
            { _id: 'website' },
            { session },
          );
          if (
            !record ||
            record.contentCount > 100 ||
            record.epoch !== (state?.epoch ?? 0) ||
            record.previous !== (state?.active ?? null)
          )
            throw conflict();
          const brand = await identity(studio, session);
          const pin = approval(record.checksum, record.history, brand, source);
          const change = transition('queued', actor.email);
          if (action === 'retry') {
            if (
              !old ||
              old.stage !== 'failed' ||
              old.attempt >= 5 ||
              old.approval !== pin
            )
              throw conflict();
            await c.updateOne(
              { _id: old._id },
              {
                ...change,
                $set: {
                  ...change.$set,
                  actor: actor.email,
                  account: res.locals.accountRevision,
                },
                $push: { ...change.$push, keys: { $each: keys } },
                $unset: { until: '', artifact: '', folder: '', lease: '' },
              },
              { session },
            );
            return old._id;
          }
          const id = randomUUID();
          await c.insertOne(
            {
              _id: id,
              release,
              keys,
              actor: actor.email,
              account: res.locals.accountRevision,
              checksum: record.checksum,
              previous: record.previous,
              source,
              approval: pin,
              createdAt: new Date(),
              attempt: 0,
              ...change.$set,
              events: [change.$push.events],
            },
            { session },
          );
          return id;
        }),
      );
      res.status(202).json({ id: result });
    } catch (e) {
      if (e instanceof MongoServerError && e.code === 11000) throw conflict();
      throw e;
    }
  });
  return router;
}
