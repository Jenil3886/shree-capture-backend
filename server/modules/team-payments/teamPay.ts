import { reviewConflicts } from '../workspace/independentReview.js';
import { customGrant } from '../iam/iamRecords.js';
import { verifyCustomWrite } from '../iam/iamRoles.js';
import {
  claimNumber,
  nextSeriesNumber,
  prepareDocumentSequences,
  teamDocumentSeries,
} from '../documents/documentNumbers.js';
import { teamDocumentFilename } from '../documents/documentNames.js';
import { createHash } from 'node:crypto';
import { Router } from 'express';
import type { MongoClient } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import {
  type Operation,
  fail,
  must,
  request,
  type Entry,
} from './teamPayModel.js';
import { ledgerQuery, read, ledgerPage } from './teamPayRead.js';
import { processEntry, save } from './teamPayPosting.js';

function permitsTeamPayWrite(
  actor: Parameters<typeof customGrant>[0],
  operation: Operation,
) {
  const grant = customGrant(actor, 'team-payments');
  if (grant?.scope !== 'all' || !grant.details) return false;
  switch (operation.type) {
    case 'terms':
    case 'exclude':
      return grant.edit === true;
    case 'approve':
      return grant.approve === true;
    case 'pay':
      return grant.pay === true;
    case 'apply':
      return grant.allocate === true;
    default:
      return false;
  }
}

export function teamPayRoutes(c: StudioCollections, client: MongoClient) {
  const router = Router();
  router.use((req, res, next) => {
    const actor = res.locals.workspaceActor;
    if (actor.role === 'owner') return next();
    const grant = customGrant(actor, 'team-payments');
    if (
      req.method === 'GET' &&
      /^\/[a-f0-9-]{36}\/?$/i.test(req.path) &&
      grant?.details &&
      grant.download &&
      (grant.scope === 'all' || (grant.scope === 'own' && actor.memberId))
    )
      return next();
    if (
      actor.role === 'custom' &&
      grant?.details &&
      req.path === '/' &&
      ((req.method === 'GET' && ['own', 'all'].includes(grant.scope)) ||
        (req.method === 'POST' && grant.scope === 'all'))
    )
      return next();
    return fail('Team financial access required.', 403);
  });
  router.get('/', async (_req, res) => {
    const actor = res.locals.workspaceActor;
    const scope = customGrant(actor, 'team-payments')?.scope;
    const params =
      _req.query.view === undefined
        ? undefined
        : ledgerQuery.safeParse(_req.query);
    if (params && !params.success) return res.sendStatus(400);
    if (scope && (!params?.success || params.data.view === 'rates'))
      return fail('Choose a team payment view.', 403);
    if (
      scope === 'own' &&
      (!actor.memberId ||
        (params?.success &&
          params.data.member &&
          params.data.member !== actor.memberId))
    )
      return fail('Member financial record unavailable.', 404);
    const data = await client.withSession((s) =>
      s.withTransaction(async () => (await read(c, s, true)).ledger, {
        readConcern: { level: 'snapshot' },
      }),
    );
    if (scope === 'own') {
      const memberId = actor.memberId;
      data.members = data.members.filter((m) => m.id === memberId);
      data.rates = [];
      data.rows = data.rows
        .filter((row) => row.member === memberId)
        .map((row) => ({
          ...row,
          history: [],
          terms: row.terms && { ...row.terms, reason: '' },
        }));
      data.events = [];
      data.payments = data.payments
        .filter((row) => row.member === memberId)
        .map((payment) => ({ ...payment, reference: '', note: '' }));
    }
    res
      .set('Cache-Control', 'no-store')
      .json(
        params?.success
          ? ledgerPage(
              data,
              scope === 'own'
                ? { ...params.data, member: actor.memberId }
                : params.data,
            )
          : data,
      );
  });
  router.get('/:id', async (req, res) => {
    const actor = res.locals.workspaceActor;
    const grant = customGrant(actor, 'team-payments');
    const entry = await c.teamLedger.findOne(
      {
        _id: req.params.id,
        ...(grant?.scope === 'own' && { member: actor.memberId }),
      },
      { projection: { paper: 1, at: 1 } },
    );
    const paper = must(entry?.paper);
    const filename = teamDocumentFilename(paper, entry?.at);
    res.json({ ...paper, pdfFilename: filename });
  });
  router.post('/', async (req, res) => {
    const parsed = request.safeParse(req.body);
    if (!parsed.success)
      return fail('Check required fields, positive amounts, date and reason.');
    const { requestId, member, operation, version } = parsed.data;
    const identity = res.locals.workspaceActor;
    const actor = String(identity.email);
    if (identity.role === 'custom' && !permitsTeamPayWrite(identity, operation))
      return fail('This team payment action requires additional access.', 403);
    const digest = createHash('sha256')
      .update(JSON.stringify({ member, operation }))
      .digest('hex');
    const result = await client.withSession((s) =>
      s.withTransaction(async () => {
        if (identity.role === 'custom') {
          const current = await verifyCustomWrite(
            c,
            s,
            res.locals as Parameters<typeof verifyCustomWrite>[2],
          );
          if (!permitsTeamPayWrite(current, operation))
            return fail('Your team payment access changed.', 403);
        }
        if (
          operation.type !== 'issue' &&
          (await reviewConflicts(c, s, actor, res.locals.accountRevision)).has(
            member,
          )
        )
          return fail(
            'A different authorized account must manage your compensation.',
            403,
          );
        // Same write lock as operational acceptance, cancellations and roster changes.
        const w = await c.workspaceData.findOneAndUpdate(
          { _id: 'studio' },
          { $inc: { teamRevision: 1 } },
          {
            session: s,
            returnDocument: 'before',
            projection: { revision: 1, scheduleRevision: 1, teamRevision: 1 },
          },
        );
        const prior = await c.teamLedger.findOne(
          { _id: requestId },
          { session: s },
        );
        if (prior) {
          if (prior.actor !== actor || prior.digest !== digest)
            fail('Request ID already used.', 409);
          await c.workspaceData.updateOne(
            { _id: 'studio' },
            { $inc: { teamRevision: -1 } },
            { session: s },
          );
          return { id: requestId, document: Boolean(prior.paper) };
        }
        if (
          !w ||
          [w.teamRevision || 0, w.scheduleRevision || 0, w.revision].join(
            '/',
          ) !== version
        )
          fail('Balances changed. Refresh and review before saving.', 409);
        const entry: Entry = {
          _id: requestId,
          member,
          actor,
          digest,
          at: new Date().toISOString(),
          op: operation,
          seq: (must(w).teamRevision || 0) + 1,
        };
        const state = await read(c, s);
        processEntry(entry, state);
        if (entry.paper) {
          const data = must(state.w).data;
          const series = teamDocumentSeries(entry.paper.title);
          await prepareDocumentSequences(c, data, s);
          entry.paper.number = nextSeriesNumber(data, series);
          await claimNumber(
            c,
            s,
            series,
            entry.paper.number,
            'team:' + entry._id,
            entry.paper.issuedOn!,
          );
          await c.workspaceData.updateOne(
            { _id: 'studio' },
            {
              $set: { 'data.documentSequences': data.documentSequences },
              $inc: { revision: 1 },
            },
            { session: s },
          );
        }
        await save(c, s, entry);
        return { id: requestId, document: Boolean(entry.paper) };
      }),
    );
    res.json(result);
  });
  return router;
}

export { type TeamEntry } from './teamPayModel.js';

export { buildWork, calculate } from './teamPayCalculation.js';

export { captureAcceptance } from './teamPayPosting.js';

export { personalPayments } from './teamPayRead.js';
