import { customGrant } from '../iam/iamRecords.js';
import { Router } from 'express';
import { type MongoClient } from 'mongodb';
import { readReport, financialOverview } from './reporting.js';
import { summarizeReport } from './reportSummary.js';
import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';

export function mountWorkspaceReports(
  router: Router,
  collections: StudioCollections,
  client: MongoClient,
) {
  router.get('/reports', async (req, res) => {
    const actor = res.locals.workspaceActor;
    const grant = customGrant(actor, 'profit-loss');
    const project = req.query.project;
    if (
      req.query.export !== undefined &&
      (req.query.export !== '1' || req.query.view !== 'summary')
    )
      return res.sendStatus(400);
    if (actor.role === 'custom' && req.query.export === '1' && !grant?.export)
      return res.sendStatus(403);
    if (
      actor.role !== 'owner' &&
      (grant?.scope !== 'all' ||
        !grant.details ||
        (project === undefined &&
          req.query.view !== 'summary' &&
          req.query.view !== 'overview'))
    )
      return res.sendStatus(403);
    if (
      project !== undefined &&
      (typeof project !== 'string' || !project || project.length > 160)
    )
      return res.sendStatus(400);
    const filters =
      req.query.view === 'summary'
        ? z
            .object({
              kind: z
                .enum(['Combined', 'Photography', 'Editing'])
                .default('Combined'),
              start: z.union([z.iso.date(), z.literal('')]).default(''),
              end: z.union([z.iso.date(), z.literal('')]).default(''),
              period: z.enum(['month', 'year']).default('month'),
            })
            .safeParse(req.query)
        : undefined;
    if (filters && (!filters.success || project !== undefined))
      return res.sendStatus(400);
    const report = await readReport(collections, client, true);
    if (filters?.success && 'projects' in report) {
      const { kind, start, end, period } = filters.data;
      const summary = summarizeReport(
        report,
        kind,
        start,
        end,
        period === 'year',
      );
      res
        .set('Cache-Control', 'no-store')
        .json({ report, summary, kind, start, end });
      return;
    }
    if (project && 'projects' in report) {
      const projects = report.projects.filter((p) => p.id === project);
      if (!projects.length) return res.sendStatus(404);
      res.set('Cache-Control', 'no-store').json({
        projects,
        costs: report.costs.filter((r) => r.project === project),
        expenses: report.expenses.filter((r) => r.project === project),
        cash: report.cash.filter((r) => r.project === project),
      });
      return;
    }
    if (req.query.view === 'overview' && 'projects' in report) {
      res.set('Cache-Control', 'no-store').json(financialOverview(report));
      return;
    }
    res.set('Cache-Control', 'no-store').json(report);
  });
}
