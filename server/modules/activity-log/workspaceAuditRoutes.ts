import { customGrant } from '../iam/iamRecords.js';
import { Router } from 'express';
import { activityPage, activityQuery } from './activityLog.js';
import type { StudioCollections } from '../../database/database.js';

export function mountWorkspaceAudit(
  router: Router,
  collections: StudioCollections,
) {
  const { workspaceAudit, users } = collections;
  router.get('/audit', async (req, res) => {
    const actor = res.locals.workspaceActor;
    const self =
      actor.role === 'custom' &&
      customGrant(actor, 'activity-log')?.scope === 'own'
        ? actor.email
        : undefined;
    if (!self && actor.role !== 'owner') return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    // Older Studio builds expect a bare array for the unfiltered URL.
    if (self || Object.keys(req.query).length) {
      const query = activityQuery.safeParse(req.query);
      if (!query.success)
        return res.status(400).json({ message: 'Invalid activity filters.' });
      return res.json(
        await activityPage({ users, workspaceAudit }, query.data, self),
      );
    }
    const events = await workspaceAudit
      .find(
        { category: { $ne: 'business' } },
        {
          projection: {
            _id: 0,
            actor: 1,
            action: 1,
            target: 1,
            timestamp: 1,
            result: 1,
          },
        },
      )
      .sort({ timestamp: -1 })
      .limit(250)
      .toArray();
    res.json(events);
  });
}
