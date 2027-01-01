import { customGrant } from '../iam/iamRecords.js';
import { documentRegister, documentScope } from './documentRegister.js';
import { auditDocumentNumbers } from './documentAudit.js';
import { documentDay, workspaceDocumentFilename } from './documentNames.js';
import { Router, type RequestHandler } from 'express';
import { type MongoClient } from 'mongodb';
import { z } from 'zod';
import { WorkspaceError } from '../workspace/workspaceCommands.js';
import type { StudioCollections } from '../../database/database.js';
import { hasPermission } from '../iam/permissions.js';
import { type StudioData } from '../workspace/workspaceModel.js';

import { readWorkspace } from '../workspace/workspaceRepository.js';

export function mountWorkspaceDocuments(
  router: Router,
  collections: StudioCollections,
  client: MongoClient,
  onlyOwner: RequestHandler,
) {
  const { workspaceData } = collections;
  const getData = () => readWorkspace(workspaceData);
  const canReadDocuments: RequestHandler = (_req, res, next) => {
    if (!hasPermission(res.locals.workspaceActor?.role, 'documents.read')) {
      res.status(403).json({
        message: 'Your role does not have permission to view issued documents.',
      });
      return;
    }
    next();
  };
  const canReadRegister: RequestHandler = (req, res, next) => {
    const actor = res.locals.workspaceActor;
    if (actor.role !== 'custom') return canReadDocuments(req, res, next);
    const grant = customGrant(actor, 'documents');
    if (
      grant?.scope === 'all' ||
      (grant?.scope === 'assigned' && actor.memberId)
    )
      return next();
    res.status(403).json({ message: 'Document register access required.' });
  };
  router.get('/document-register', canReadRegister, async (req, res) => {
    const params = z
      .object({
        q: z.string().max(160).default(''),
        page: z.coerce.number().int().min(1).max(1000000).default(1),
      })
      .safeParse(req.query);
    if (!params.success)
      throw new WorkspaceError(422, 'Check the search and page.');
    const actor = res.locals.workspaceActor;
    const payroll = customGrant(actor, 'team-payments');
    const teamMember = payroll?.scope === 'own' ? actor.memberId : undefined;
    const includeTeam =
      actor.role === 'owner' ||
      (payroll?.details &&
        payroll.download &&
        (payroll.scope === 'all' || !!teamMember));

    const assignedMember =
      customGrant(actor, 'documents')?.scope === 'assigned'
        ? actor.memberId
        : undefined;
    const result = await client.withSession((session) =>
      session.withTransaction(
        () =>
          documentRegister(
            collections,
            session,
            Boolean(includeTeam),
            params.data.q,
            params.data.page,
            assignedMember,
            teamMember,
          ),
        { readConcern: { level: 'snapshot' } },
      ),
    );
    res.json(result);
  });
  router.get('/document-number-audit', onlyOwner, async (_req, res) => {
    const result = await client.withSession((session) =>
      session.withTransaction(
        () => auditDocumentNumbers(collections, session),
        {
          readConcern: { level: 'snapshot' },
        },
      ),
    );
    res.json(result);
  });
  router.get(
    '/documents/:id',
    (req, res, next) => {
      const actor = res.locals.workspaceActor;
      if (actor.role !== 'custom') return canReadDocuments(req, res, next);
      const grant = customGrant(actor, 'documents');
      if (
        grant &&
        ['assigned', 'all'].includes(grant.scope) &&
        (req.query.view === 'preview'
          ? grant.details || grant.download
          : grant.download)
      )
        return next();
      return res.sendStatus(403);
    },
    async (req, res) => {
      const actor = res.locals.workspaceActor;
      if (actor.role === 'custom') {
        const id = req.params.id;
        const grant = customGrant(actor, 'documents');
        const assigned =
          grant?.scope === 'assigned' ? actor.memberId : undefined;
        if (grant?.scope === 'assigned' && !assigned)
          return res.sendStatus(403);
        const result = await client.withSession((session) =>
          session.withTransaction(
            async () => {
              const row = await workspaceData.findOne(
                { _id: 'studio' },
                { session },
              );
              const d = row?.data.documents.find((item) => item.id === id);
              if (!row || !d)
                throw new WorkspaceError(404, 'Document not found.');
              const access = await documentScope(
                collections,
                session,
                row.data,
                assigned,
              );
              if (!access.canReadDocument(d))
                throw new WorkspaceError(404, 'Document not found.');
              if (req.query.view !== 'preview') {
                const audit = !d.issuedOn
                  ? await collections.workspaceAudit.findOne(
                      {
                        target: d.id,
                        action: {
                          $in: ['quote.issue', 'bill.issue', 'payment.record'],
                        },
                      },
                      { session, projection: { timestamp: 1 } },
                    )
                  : null;
                return {
                  ...d,
                  pdfFilename: workspaceDocumentFilename(
                    d,
                    audit?.timestamp && documentDay(audit.timestamp),
                  ),
                };
              }
              const linked = row.data.documents
                .filter(
                  (other) =>
                    other.id !== id &&
                    ((d.bookingId && d.bookingId === other.bookingId) ||
                      (d.estimateId && d.estimateId === other.estimateId)) &&
                    access.canReadDocument(other),
                )
                .map(({ id, kind, number, bookingId, estimateId }) => ({
                  id,
                  kind,
                  number,
                  bookingId,
                  estimateId,
                }));
              return {
                revision: row.revision,
                data: {
                  documents: [d, ...linked],
                  finance: row.data.finance?.filter(
                    (e) => e.type === 'void' && e.doc === id,
                  ),
                },
              };
            },
            { readConcern: { level: 'snapshot' } },
          ),
        );
        res.set('Cache-Control', 'private, no-store').json(result);
        return;
      }
      if (req.query.view === 'preview') {
        const id = req.params.id;
        const fields =
          'issuedOn receiptType projectReference separateBookingConfirmation paymentSchedule id number templateVersion brand crewLayout kind financial jobId due balance advance subtotal client.name client.address client.id client.phone client.couple studio.name studio.address studio.email studio.contacts date events deliverables total received transaction rows note standard terms validUntil estimateId bookingId';
        const row = await workspaceData
          .aggregate<{
            revision: number;
            selected: StudioData['documents'];
            links: Pick<
              StudioData['documents'][number],
              'id' | 'number' | 'kind' | 'bookingId' | 'estimateId'
            >[];
            finance: { type: string; doc: string }[];
          }>([
            { $match: { _id: 'studio', 'data.documents.id': id } },
            {
              $project: {
                revision: 1,
                selected: {
                  $filter: {
                    input: '$data.documents',
                    as: 'doc',
                    cond: { $eq: ['$$doc.id', { $literal: id }] },
                  },
                },
                links: '$data.documents',
                finance: {
                  $filter: {
                    input: { $ifNull: ['$data.finance', []] },
                    as: 'e',
                    cond: {
                      $and: [
                        { $eq: ['$$e.doc', { $literal: id }] },
                        { $eq: ['$$e.type', 'void'] },
                      ],
                    },
                  },
                },
              },
            },
            {
              $project: {
                revision: 1,
                ...Object.fromEntries(
                  fields.split(' ').map((k) => ['selected.' + k, 1]),
                ),
                'links.id': 1,
                'links.kind': 1,
                'links.number': 1,
                'links.estimateId': 1,
                'links.bookingId': 1,
                'finance.type': 1,
                'finance.doc': 1,
              },
            },
          ])
          .next();
        const d = row?.selected[0];
        if (!row || !d) throw new WorkspaceError(404, 'Document not found.');
        const linked = row.links.filter(
          (x) =>
            x.id !== id &&
            ((d.bookingId && d.bookingId === x.bookingId) ||
              (d.estimateId && d.estimateId === x.estimateId)),
        );
        res.set('Cache-Control', 'no-store').json({
          revision: row.revision,
          data: { documents: [d, ...linked], finance: row.finance },
        });
        return;
      }
      const { data } = await getData();
      const document = data.documents.find((d) => d.id === req.params.id);
      if (!document) {
        res.status(404).json({ message: 'Document not found.' });
        return;
      }
      const audit = !document.issuedOn
        ? await collections.workspaceAudit.findOne(
            {
              target: document.id,
              action: { $in: ['quote.issue', 'bill.issue', 'payment.record'] },
            },
            { projection: { timestamp: 1 } },
          )
        : null;
      const pdfFilename = workspaceDocumentFilename(
        document,
        audit?.timestamp && documentDay(audit.timestamp),
      );
      res.json({ ...document, pdfFilename });
    },
  );
}
