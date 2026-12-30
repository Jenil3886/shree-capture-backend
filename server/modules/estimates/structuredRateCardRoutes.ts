import {
  approvedRateCard,
  previousStarterLabel,
} from '../packages/approvedRateCard.js';
import { standardServiceRates } from './estimateDefaults.js';
import { isDeepStrictEqual } from 'node:util';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';
import {
  id,
  invalid,
  maxPaise,
  unique,
  type Catalog,
} from './structuredEstimate.js';
import {
  type Author,
  type Receipt,
  serviceKey,
} from './structuredEstimateRepository.js';
import { request, parse } from './structuredEstimateValidation.js';
import type { ClientSession } from 'mongodb';

export function mountStructuredRateCard(
  router: Router,
  c: StudioCollections,
  actor: RequestHandler,
  write: <Body extends z.infer<typeof request>>(
    action: string,
    body: Body,
    actor: Author,
    run: (session: ClientSession) => Promise<Receipt['result']>,
  ) => Promise<Receipt['result']>,
) {
  const { estimateCatalog } = c;
  async function starterEntries(session?: import('mongodb').ClientSession) {
    const existing = await estimateCatalog
      .find({ head: true, 'value.kind': 'service' }, { session })
      .toArray();
    const keys = new Set(existing.map(({ value }) => serviceKey(value)));
    const ids = new Set(existing.map((row) => row.id));
    return approvedRateCard.filter(
      (row, index) =>
        !ids.has(row.id) &&
        !keys.has(serviceKey(row.value)) &&
        !keys.has(serviceKey(previousStarterLabel(index, row.value.name))),
    );
  }
  router.get('/defaults/rate-card', actor, async (req, res) => {
    res.json({
      items:
        req.query.reference === '1' ? approvedRateCard : await starterEntries(),
    });
  });
  router.post('/defaults/rate-card', actor, async (req, res) => {
    const body = parse(
      request.extend({
        publish: z.boolean().default(false),
        initialize: z.boolean().default(false),
      }),
      req.body,
    );
    const author: Author = res.locals.workspaceActor;
    res.json(
      await write('catalog.rateCard', body, author, async (session) => {
        if (
          body.initialize &&
          (await estimateCatalog.findOne(
            { 'value.kind': 'service' },
            { session, projection: { _id: 1 } },
          ))
        )
          return { id: 'standard-rate-card', version: 0 };
        const entries = (await starterEntries(session)).map((row) => ({
          ...row,
          serviceKey: serviceKey(row.value),
          value: {
            ...row.value,
            includeByDefault: body.initialize || body.publish,
          } as Catalog,
        }));
        if (entries.length) {
          await estimateCatalog.insertMany(entries, { session });
          if (body.initialize || body.publish)
            await requireRateReview(estimateCatalog, session);
          await c.workspaceAudit.insertOne(
            {
              actor: author.email,
              category: 'business',
              action: 'structuredEstimate.rateCardImported',
              operationId: body.requestId,
              target: 'standard-rate-card',
              timestamp: new Date(),
              result: 'success',
            },
            { session },
          );
        }
        return { id: 'standard-rate-card', version: entries.length };
      }),
    );
  });
  const ratePrice = z.strictObject({
    unitPaise: z.int().min(0).max(maxPaise),
    onRequest: z.boolean(),
  });
  router.post('/defaults/rate-card/prices', actor, async (req, res) => {
    const body = parse(
      request.extend({
        changes: z
          .array(
            z.strictObject({
              id,
              revision: z.int().positive(),
              included: z.boolean(),
              base: ratePrice,
              variants: z.array(ratePrice.extend({ id })).max(30),
            }),
          )
          .min(1)
          .max(200),
      }),
      req.body,
    );
    unique(
      body.changes.map((row) => row.id),
      'service IDs',
    );
    const author: Author = res.locals.workspaceActor;
    res.json(
      await write('catalog.ratePrices', body, author, async (session) => {
        let affectsStandard = false;
        for (const row of body.changes) {
          const current = await estimateCatalog.findOne(
            { head: true, id: row.id },
            { session },
          );
          if (
            !current ||
            current.value.kind !== 'service' ||
            current.value.archived ||
            current.revision !== row.revision
          )
            throw new WorkspaceError(
              409,
              'A service changed. Refresh the rate card and try again.',
            );
          const service = current.value;
          if (
            row.variants.length !== service.variants.length ||
            row.variants.some(
              (variant, index) => variant.id !== service.variants[index]?.id,
            )
          )
            invalid('The service options changed.');
          const prices = row.variants.length ? row.variants : [row.base];
          if (
            [row.base, ...row.variants].some(
              (price) => price.onRequest && price.unitPaise > 0,
            ) ||
            (row.included &&
              prices.some((price) => !price.onRequest && price.unitPaise <= 0))
          )
            invalid(
              'Enter a positive price or choose Price on request for every included service.',
            );
          const value = {
            ...service,
            ...row.base,
            includeByDefault: row.included,
            variants: service.variants.map((variant, index) => ({
              ...variant,
              ...row.variants[index],
            })),
          };
          const revision = current.revision + 1;
          await estimateCatalog.updateOne(
            { _id: current._id },
            { $set: { head: false } },
            { session },
          );
          await estimateCatalog.insertOne(
            { ...current, _id: current.id + ':' + revision, revision, value },
            { session },
          );
          affectsStandard ||= !isDeepStrictEqual(
            standardServiceRates(service),
            standardServiceRates(value),
          );
        }
        if (affectsStandard) await requireRateReview(estimateCatalog, session);
        await c.workspaceAudit.insertOne(
          {
            actor: author.email,
            category: 'business',
            action: 'structuredEstimate.rateCardUpdated',
            operationId: body.requestId,
            target: 'standard-rate-card',
            timestamp: new Date(),
            result: 'success',
          },
          { session },
        );
        return { id: 'standard-rate-card', version: body.changes.length };
      }),
    );
  });
}

export async function requireRateReview(
  estimateCatalog: StudioCollections['estimateCatalog'],
  session: ClientSession,
) {
  const standard = await estimateCatalog.findOne(
    {
      head: true,
      'value.kind': 'proposal',
      'value.preset': 'Studio default',
      'value.archived': false,
    },
    { session },
  );
  if (!standard || standard.value.kind !== 'proposal') return;
  // Advance the catalogue revision so an approval made in another tab cannot cover changed rates.
  await estimateCatalog.updateOne(
    { _id: standard._id },
    { $set: { head: false } },
    { session },
  );
  const revision = standard.revision + 1;
  await estimateCatalog.insertOne(
    {
      ...standard,
      _id: standard.id + ':' + revision,
      revision,
      value: { ...standard.value, approvedStandard: false },
    },
    { session },
  );
}
