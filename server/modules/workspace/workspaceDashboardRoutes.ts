import { Router, type RequestHandler } from 'express';
import { type MongoClient } from 'mongodb';
import { readReport } from '../reports/reporting.js';
import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';

export function mountWorkspaceDashboard(
  router: Router,
  collections: StudioCollections,
  client: MongoClient,
  onlyOwner: RequestHandler,
) {
  const { workspaceAudit } = collections;
  router.get('/dashboard', async (req, res) => {
    const role = res.locals.workspaceActor.role;
    if (role !== 'owner' && role !== 'manager') return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    const page = z.coerce.number().int().min(1).max(100000);
    const parsed = z
      .object({
        deadlines: page.default(1),
        members: page.default(1),
        backlog: page.optional(),
        work: page.optional(),
      })
      .safeParse(req.query);
    if (!parsed.success) return res.sendStatus(400);
    const report = await readReport(collections, client, false);
    if (req.query.view !== 'summary' || !('deadlines' in report)) {
      res.json(report);
      return;
    }
    const pages = parsed.data;
    const slice = <T>(rows: T[], n?: number) =>
      n ? rows.slice((n - 1) * 25, n * 25) : [];
    res.json({
      ...report,
      deadlines: slice(report.deadlines, pages.deadlines),
      members: slice(report.members, pages.members),
      backlog: slice(report.backlog, pages.backlog),
      work: slice(report.work, pages.work),
      counts: {
        deadlines: report.deadlines.length,
        members: report.members.length,
        backlog: report.backlog.length,
        work: report.work.length,
        overdue: report.overdue,
        hold: report.backlog.filter((j) => j.stage === 'On hold').length,
        review: report.backlog.filter((j) => /review/i.test(j.stage)).length,
        today: report.work.filter((w) => w.today).length,
      },
    });
  });
  router.get('/business-activity', onlyOwner, async (req, res) => {
    const query = z
      .object({
        category: z
          .enum(['team', 'billing', 'editing', 'assignment', 'all'])
          .default('all'),
        page: z.coerce.number().int().min(1).max(100000).default(1),
      })
      .safeParse(req.query);
    if (!query.success) return res.sendStatus(400);
    const { category, page } = query.data;
    const rows = await workspaceAudit
      .find(
        {
          category: 'business',
          ...(category !== 'all' && { action: new RegExp('^' + category) }),
        },
        {
          projection: {
            action: 1,
            timestamp: 1,
            actor: 1,
            projectId: 1,
            crew: 1,
            documentNumber: 1,
            result: 1,
          },
        },
      )
      .sort({ timestamp: -1, _id: -1 })
      .skip((page - 1) * 20)
      .limit(21)
      .toArray();
    res
      .set('Cache-Control', 'no-store')
      .json({ items: rows.slice(0, 20), more: rows.length > 20 });
  });
}
