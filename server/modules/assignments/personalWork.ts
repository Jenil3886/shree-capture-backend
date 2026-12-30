import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';
import type { RequestHandler } from 'express';
import { customGrant } from '../iam/iamRecords.js';
import { personalPayments } from '../team-payments/teamPay.js';

const page = z.coerce.number().int().min(1).max(100000).default(1);
const query = z.strictObject({
  history: page,
  upcoming: page,
  editing: page,
  today: page,
  payments: page,
});
const size = 5;
type Task = {
  id: string;
  project: string;
  title: string;
  job?: string;
  due?: string;
  status: string;
  dates: { start: string; end: string }[];
};
type Result = Record<'today' | 'upcoming' | 'history' | 'editing', Task[]> & {
  counts: { _id: string; count: number }[];
  reserved: unknown[];
};

export function personalWork(c: StudioCollections): RequestHandler {
  return async (req, res) => {
    const actor = res.locals.workspaceActor;
    const memberId = actor.linkedMemberId;
    const owner = actor.role === 'owner';
    const dashboard = customGrant(actor, 'dashboard');
    if (!memberId || (!owner && (!dashboard || dashboard.scope === 'none')))
      return res.sendStatus(403);
    const input = query.safeParse(req.query);
    if (!input.success) return res.sendStatus(400);
    const pages = input.data;
    const allowed = (key: string, scope: string) => {
      const grant = customGrant(actor, key);
      return (
        owner ||
        grant?.scope === scope ||
        (grant?.scope === 'all' && grant.details === true)
      );
    };
    const shoots = allowed('assignments', 'own'),
      edits = allowed('delivery', 'assigned');
    const payroll = customGrant(actor, 'team-payments');
    const pay =
      owner || (payroll?.details && ['all', 'own'].includes(payroll.scope));
    const day = new Date().toLocaleDateString('en-CA', {
      timeZone: 'Asia/Kolkata',
    });
    const slice = (group: keyof typeof pages) => [
      { $match: { group } },
      {
        $sort:
          group === 'history'
            ? { when: -1, id: -1 }
            : { when: 1, id: 1, slotIndex: 1 },
      },
      { $skip: (pages[group] - 1) * size },
      { $limit: size },
      { $unset: ['when', 'group', 'reserved', 'slotIndex'] },
    ];
    const [profile, rows, paymentPage] = await Promise.all([
      c.teamMembers.findOne(
        { _id: memberId, active: true },
        {
          projection: {
            unavailable: {
              $elemMatch: { from: { $lte: day }, to: { $gte: day } },
            },
          },
        },
      ),
      c.workAssignments
        .aggregate<Result>([
          {
            $match: {
              memberId,
              status: {
                $in: ['Confirmed', 'In progress', 'Submitted', 'Completed'],
              },
              'scope.kind': {
                $in: [
                  ...(shoots ? ['booking', 'shoot'] : []),
                  ...(edits ? ['editing'] : []),
                ],
              },
            },
          },
          {
            $project: {
              _id: 0,
              id: '$_id',
              project: 1,
              status: 1,
              title: { $ifNull: ['$editing.name', '$role'] },
              job: {
                $cond: [
                  { $eq: ['$scope.kind', 'editing'] },
                  '$scope.projectId',
                  '$$REMOVE',
                ],
              },
              due: '$editing.due',
              history: { $in: ['$status', ['Submitted', 'Completed']] },
              dates: {
                $map: {
                  input: { $ifNull: ['$intervals', []] },
                  as: 'slot',
                  in: { start: '$$slot.start', end: '$$slot.end' },
                },
              },
              last: { $arrayElemAt: ['$history.at', -1] },
            },
          },
          {
            $set: {
              reserved: {
                $and: [
                  { $ne: ['$status', 'Completed'] },
                  {
                    $anyElementTrue: [
                      {
                        $map: {
                          input: '$dates',
                          as: 'slot',
                          in: {
                            $and: [
                              { $lt: ['$$slot.start', day + 'T24:00'] },
                              { $gte: ['$$slot.end', day] },
                            ],
                          },
                        },
                      },
                    ],
                  },
                ],
              },
              slot: {
                $cond: [{ $or: ['$history', '$job'] }, [null], '$dates'],
              },
            },
          },
          { $unwind: { path: '$slot', includeArrayIndex: 'slotIndex' } },
          {
            $set: {
              group: {
                $switch: {
                  branches: [
                    { case: '$history', then: 'history' },
                    { case: '$job', then: 'editing' },
                    {
                      case: { $gte: ['$slot.start', day + 'T24:00'] },
                      then: 'upcoming',
                    },
                    { case: { $gte: ['$slot.end', day] }, then: 'today' },
                  ],
                  default: 'past',
                },
              },
              when: {
                $cond: [
                  '$history',
                  {
                    $ifNull: [
                      '$last',
                      {
                        $ifNull: [
                          '$due',
                          { $arrayElemAt: ['$dates.start', 0] },
                        ],
                      },
                    ],
                  },
                  { $ifNull: ['$slot.start', '$due'] },
                ],
              },
              dates: { $cond: ['$slot', ['$slot'], []] },
            },
          },
          { $unset: ['slot', 'history', 'last'] },
          {
            $facet: {
              counts: [{ $group: { _id: '$group', count: { $sum: 1 } } }],
              reserved: [
                { $match: { reserved: true } },
                { $limit: 1 },
                { $project: { id: 1 } },
              ],
              today: slice('today'),
              upcoming: slice('upcoming'),
              editing: slice('editing'),
              history: slice('history'),
            },
          },
        ])
        .next(),
      pay ? personalPayments(c, memberId, pages.payments, size) : null,
    ]);
    const counts = Object.fromEntries(
      (rows?.counts ?? []).map((r) => [r._id, r.count]),
    );
    res
      .set('Cache-Control', 'no-store')
      .json({
        shoots,
        edits,
        unavailable: profile?.unavailable ?? null,
        reserved: !!rows?.reserved.length,
        payments: paymentPage?.items ?? null,
        size,
        counts: {
          today: 0,
          upcoming: 0,
          editing: 0,
          history: 0,
          ...counts,
          payments: paymentPage?.total ?? 0,
        },
        tasks: rows
          ? [...rows.today, ...rows.upcoming, ...rows.editing, ...rows.history]
          : [],
      });
  };
}
