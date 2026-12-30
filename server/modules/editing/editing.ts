import { reviewConflicts } from '../workspace/independentReview.js';
import { syncDates } from '../bookings/commitments.js';
import { captureAcceptance } from '../team-payments/teamPay.js';
import { randomUUID as uid, createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { MongoClient } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import type { Assignment } from '../assignments/assignments.js';
import { blankWorkspace } from '../workspace/workspaceCommands.js';
import { hasPermission } from '../iam/permissions.js';
import { customGrant } from '../iam/iamRecords.js';
import { verifyCustomWrite } from '../iam/iamRoles.js';
import { id, operation } from './editingValidation.js';
import { type EditingJob, editingProjection } from './editingModel.js';
import {
  active,
  describe,
  progress,
  jobsFor,
  sum,
} from './editingPresentation.js';
import { newOutput, day, ref } from './editingJobs.js';
import { canManageEditing, mayPerformEditing } from './editingPermissions.js';
import { fail, requireValue, record, update } from './editingMutation.js';

export function editingRoutes(c: StudioCollections, client: MongoClient) {
  const router = Router();
  router.use((_req, res, next) => {
    const actor = res.locals.workspaceActor;
    res.set('Cache-Control', 'no-store');
    if (
      actor.role === 'custom'
        ? !canManageEditing(actor) &&
          (customGrant(actor, 'delivery')?.scope !== 'assigned' ||
            !actor.memberId)
        : !hasPermission(actor.role, 'delivery.read') ||
          (actor.role === 'editor' && !actor.memberId)
    )
      fail('Editing access required.', 403);
    next();
  });
  router.post('/', async (req, res) => {
    const parsed = z
      .strictObject({ requestId: id, operation })
      .safeParse(req.body);
    if (!parsed.success)
      return fail('Check required fields, quantities, dates and HTTPS links.');
    const { requestId, operation: op } = parsed.data;
    const identity = res.locals.workspaceActor;
    const { role, memberId, email: actor } = identity;
    const custom = role === 'custom';
    const editor =
      role === 'editor'
        ? memberId
        : ['start', 'submit'].includes(op.type)
          ? identity.linkedMemberId
          : undefined;
    if (
      (custom
        ? !mayPerformEditing(identity, op)
        : !hasPermission(role, 'delivery.write')) ||
      (editor && !['start', 'submit'].includes(op.type))
    )
      fail('Scheduling permission required.', 403);
    const digest = createHash('sha256')
      .update('editing' + JSON.stringify(op))
      .digest('hex');
    const result = await client.withSession((session) =>
      session.withTransaction(async () => {
        if (custom) {
          const affirmed = await verifyCustomWrite(
            c,
            session,
            res.locals as Parameters<typeof verifyCustomWrite>[2],
          );
          if (
            !mayPerformEditing(affirmed, op) ||
            canManageEditing(affirmed) !== canManageEditing(identity)
          )
            fail('Editing permission changed.', 403);
        }
        const w = await c.workspaceData.findOneAndUpdate(
          { _id: 'studio' },
          {
            $inc: { scheduleRevision: 1 },
            $setOnInsert: {
              data: blankWorkspace(),
              revision: 0,
              replays: [],
            },
          },
          { session, upsert: true, returnDocument: 'after' },
        );
        const { data, replays } = requireValue(w);
        if (
          editor &&
          (!('task' in op) ||
            !('output' in op) ||
            !(await c.workAssignments.findOne(
              {
                _id: op.task,
                memberId: editor,
                'scope.projectId': op.id,
                'scope.kind': 'editing',
                ...(custom && {
                  'scope.eventId': op.output,
                  status: { $in: ['Confirmed', 'In progress', 'Submitted'] },
                }),
              },
              { session },
            )))
        )
          fail('Assignment unavailable.', 403);
        const replay = replays.find((r) => r.requestId === requestId);
        if (replay) {
          if (replay.actor !== actor || replay.digest !== digest)
            fail('Request ID already used.', 409);
          return replay.result;
        }
        let job: EditingJob;
        if (op.type === 'create') {
          let clientId = op.clientId;
          if (!clientId) {
            if (!op.client) return fail('Choose or create a client.');
            clientId = uid();
            data.clients.push({
              id: clientId,
              name: op.client,
              phone: op.phone || '',
              address: '',
              couple: '',
            });
          }
          requireValue(data.clients.find((x) => x.id === clientId));
          if (
            op.repeat &&
            !jobsFor(
              data,
              await c.editingJobs
                .find({ _id: op.repeat }, { session })
                .toArray(),
            ).some((j) => j._id === op.repeat)
          )
            fail('Unknown original job.');
          const key = uid();
          job = {
            _id: key,
            ref: ref(key),
            clientId,
            name: op.name,
            brief: op.brief,
            external: op.external,
            priority: op.priority,
            due: op.due,
            created: day(),
            revision: 0,
            outputs: op.outputs.map(newOutput),
            state: 'Active',
            history: [],
            amount: op.amount,
            repeat: op.repeat,
          };
          record(
            job,
            actor,
            op.repeat ? 'Repeat scope confirmed' : 'Job received',
          );
        } else {
          const existing = await c.editingJobs.findOne(
            { _id: op.id },
            { session },
          );
          job =
            existing ||
            requireValue(jobsFor(data, []).find((j) => j._id === op.id));
          if (job.revision !== op.revision)
            fail('Work changed. Refresh and review before saving.', 409);
          const tasks = await c.workAssignments
            .find(
              { 'scope.kind': 'editing', 'scope.projectId': job._id },
              { session },
            )
            .toArray();
          if (
            op.type === 'accept' ||
            op.type === 'return' ||
            op.type === 'approve' ||
            (op.type === 'deliver' && op.approval)
          ) {
            const conflicts = await reviewConflicts(
              c,
              session,
              identity.email,
              res.locals.accountRevision,
            );
            const batch =
              'batch' in op
                ? job.outputs
                    .find((o) => o.id === op.output)
                    ?.batches.find((b) => b.id === op.batch)
                : undefined;
            if (
              tasks.some(
                (a) =>
                  a.memberId &&
                  conflicts.has(a.memberId) &&
                  ('task' in op
                    ? a._id === op.task
                    : a._id === batch?.task || a.editing?.batch === op.batch),
              )
            )
              fail('Another manager must review your work.', 403);
          }
          const prior = new Map(tasks.map((a) => [a._id, a.revision]));
          await update(c, session, data, job, tasks, op, actor, editor);
          for (const a of tasks)
            if (prior.get(a._id) !== a.revision) {
              await c.workAssignments.replaceOne({ _id: a._id }, a, {
                upsert: true,
                session,
              });
              await captureAcceptance(c, session, a, actor);
            }
          if (job.bookingId) {
            const booking = requireValue(
              data.bookings.find((b) => b.id === job.bookingId),
            );
            for (const o of job.outputs) {
              let d = booking.deliverables.find((d) => d.id === o.id);
              if (!d) {
                d = {
                  id: o.id,
                  name: o.name,
                  owner: '',
                  due: o.due,
                  selected: 0,
                  stage: 'In editing',
                };
                booking.deliverables.push(d);
              }
              d.due = o.due;
              const { stage } = progress(o, tasks);
              if (stage === 'Delivered') d.stage = 'Delivered';
              else if (
                stage === 'Ready for delivery' &&
                o.batches.reduce((n, b) => n + b.quantity, 0) === o.quantity &&
                o.batches.every((b) =>
                  ['Approved', 'Delivered'].includes(b.stage),
                )
              )
                d.stage = 'Approved';
              else if (stage === 'Revision required') d.stage = 'In editing';
            }
            syncDates(booking, job);
          }
        }
        for (const o of job.outputs)
          for (const f of o.files) if (!f.by) f.by = actor;
        job.revision++;
        await c.editingJobs.replaceOne({ _id: job._id }, job, {
          session,
          upsert: true,
        });
        await c.workspaceAudit.insertOne(
          {
            actor,
            action: 'editing.' + op.type,
            category: 'business',
            target: job.ref,
            operationId: requestId,
            projectId: job._id,
            ...('output' in op && { outputId: op.output }),
            timestamp: new Date(),
            result: 'success',
          },
          { session },
        );
        const result = { id: job._id };
        await c.workspaceData.updateOne(
          { _id: 'studio' },
          {
            $set: { data },
            $inc: { revision: 1 },
            $push: { replays: { actor, digest, requestId, result } },
          },
          { session },
        );
        return result;
      }),
    );
    res.json(result);
  });

  router.get('/workload/:memberId', async (req, res) => {
    const actor = res.locals.workspaceActor;
    if (
      !['manager', 'owner'].includes(actor.role) &&
      !(canManageEditing(actor) && customGrant(actor, 'delivery')?.allocate)
    )
      return fail('Scheduling permission required.', 403);
    const tasks = await c.workAssignments
      .find(
        {
          'scope.kind': 'editing',
          memberId: req.params.memberId,
          status: { $in: ['Confirmed', 'In progress', 'Submitted'] },
        },
        { projection: { 'editing.due': 1 } },
      )
      .toArray();
    res.json({
      total: tasks.length,
      deadlines: tasks.map((a) => a.editing!.due),
    });
  });
  router.get(['/', '/:id'], async (req, res) => {
    const actor = res.locals.workspaceActor;
    const { role, memberId } = actor;
    const custom = role === 'custom';
    const scopedEditor = custom && !canManageEditing(actor);
    const editor = role === 'editor' || scopedEditor ? memberId : undefined;
    if (custom && req.params.id === 'calendar')
      return fail('This schedule is unavailable.', 403);
    const month = req.query.month;
    if (
      req.params.id === 'calendar' &&
      month !== undefined &&
      (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    )
      return res.sendStatus(400);
    const single = !!req.params.id && req.params.id !== 'calendar';
    const [workspace, stored, tasks] = await Promise.all([
      c.workspaceData.findOne(
        { _id: 'studio' },
        {
          projection: editingProjection,
        },
      ),
      c.editingJobs
        .find(single ? { _id: req.params.id } : {}, {
          projection: single && !editor ? {} : { history: 0 },
        })
        .toArray(),
      c.workAssignments
        .find(
          {
            'scope.kind': 'editing',
            ...(single && { 'scope.projectId': req.params.id }),
            ...(editor && { memberId: editor }),
            ...(scopedEditor && {
              status: { $in: ['Confirmed', 'In progress', 'Submitted'] },
            }),
          },
          { projection: { history: 0 } },
        )
        .toArray(),
    ]);
    const data = workspace?.data || blankWorkspace();
    const grouped = new Map<string, Assignment[]>();
    for (const a of tasks) {
      const id = a.scope.projectId;
      const group = grouped.get(id) || [];
      group.push(a);
      grouped.set(id, group);
    }
    const names = new Map(data.clients.map((c) => [c.id, c.name]));
    const all = jobsFor(data, stored)
      .filter((j) => !single || j._id === req.params.id)
      .map((j) => describe(j, data, grouped.get(j._id) || [], editor, names))
      .map((job) =>
        custom
          ? {
              ...job,
              amount: undefined,
              history: (job.history ?? []).filter(
                (entry) => entry.charge === undefined,
              ),
              tasks: job.tasks.map((task) => ({
                _id: task._id,
                revision: task.revision,
                scope: task.scope,
                project: task.project,
                role: task.role,
                responsibilities: task.responsibilities,
                leadMinutes: task.leadMinutes,
                history: [],
                intervals: [],
                notes: '',
                memberId: task.memberId,
                memberName: task.memberName,
                status: task.status,
                editing: task.editing,
              })),
              outputs: job.outputs.map((output) => ({
                ...output,
                workflow: undefined,
              })),
            }
          : job,
      )
      .filter((j) => !editor || (j.tasks.length && j.state !== 'Cancelled'));
    if (req.params.id === 'calendar' && !editor) {
      const deadlines = all
        .filter((j) => j.state === 'Active' && j.stage !== 'Delivered')
        .flatMap((j) => [
          ...j.outputs
            .filter(
              (o) =>
                o.due &&
                o.stage !== 'Delivered' &&
                !j.tasks.some(
                  (a) =>
                    active(a) &&
                    a.scope.eventId === o.id &&
                    a.editing?.due === o.due,
                ),
            )
            .map((o) => ({
              id: j._id + o.id,
              job: j._id,
              name: o.name,
              due: o.due,
              owner: j.name,
            })),
          ...j.tasks.filter(active).map((a) => ({
            id: a._id,
            job: j._id,
            name: j.name + ' · ' + a.editing!.name,
            due: a.editing!.due,
            memberId: a.memberId,
            owner: a.memberName,
          })),
          ...(j.due &&
          !j.outputs.some((o) => o.due === j.due && o.stage !== 'Delivered')
            ? [
                {
                  id: j._id,
                  job: j._id,
                  name: j.name,
                  due: j.due,
                  owner: 'Job',
                },
              ]
            : []),
        ]);
      res.json({
        deadlines: month
          ? deadlines.filter((d) => d.due?.startsWith(String(month)))
          : deadlines,
      });
      return;
    }
    if (req.params.id) {
      const job = requireValue(all.find((j) => j._id === req.params.id));
      const b =
        !editor && job.bookingId
          ? data.bookings.find((b) => b.id === job.bookingId)
          : undefined;
      res.json({
        ...job,
        ...(b && {
          booking: {
            status: b.status,
            ...(!custom &&
              b.acceptedOn && {
                estimateId: b.estimateId,
                version: b.version,
              }),
          },
        }),
      });
      return;
    }
    const {
      q = '',
      clientId,
      bookingId,
      member,
      view,
      service,
      sort,
      size = '25',
      page = '1',
      from,
      to,
    } = req.query;
    const matches = all.filter(
      (j) =>
        (!clientId || clientId === j.clientId) &&
        (!bookingId || bookingId === j.bookingId) &&
        (!member || j.tasks.some((a) => a.memberId === member)) &&
        (!service || j.outputs.some((o) => o.service === service)) &&
        (!from || j.nextDue >= String(from)) &&
        (!to || (j.nextDue && j.nextDue <= String(to))) &&
        [j.name, j.ref, j.client, j.external, ...j.outputs.map((o) => o.name)]
          .join(' ')
          .toLowerCase()
          .includes(String(q).toLowerCase()),
    );
    const views: Record<string, typeof matches> = {
      'All jobs': matches,
      'Booking-based': matches.filter((j) => j.bookingId),
      Standalone: matches.filter((j) => !j.bookingId),
      Unassigned: matches.filter((j) => j.unassigned && j.state === 'Active'),
      'In progress': matches.filter(
        (j) =>
          j.state === 'Active' &&
          j.tasks.some((a) => a.status === 'In progress'),
      ),
      'Awaiting review': matches.filter(
        (j) =>
          j.state === 'Active' &&
          j.outputs.some(
            (o) =>
              ['Internal review', 'Client review', 'Accepted'].includes(
                o.stage,
              ) ||
              o.batches.some(
                (b) => b.stage === 'Accepted' || b.stage === 'Client review',
              ),
          ),
      ),
      Overdue: matches.filter((j) => j.overdue),
      Delivered: matches.filter((j) => j.stage === 'Delivered'),
      'On hold': matches.filter((j) => j.state === 'On hold'),
      Cancelled: matches.filter((j) => j.state === 'Cancelled'),
    };
    if (req.query.active === '1')
      views['All jobs'] = matches.filter(
        (j) => j.state === 'Active' && j.stage !== 'Delivered',
      );
    const rows = Object.hasOwn(views, String(view))
      ? views[String(view)]
      : matches;
    rows.sort(
      (a, b) =>
        (sort === 'Name'
          ? a.name.localeCompare(b.name)
          : sort === 'Newest'
            ? b.created.localeCompare(a.created)
            : (a.nextDue || 'z').localeCompare(b.nextDue || 'z')) ||
        a._id.localeCompare(b._id),
    );
    const n = [10, 25, 50].includes(Number(size)) ? Number(size) : 25,
      offset = Math.max(0, (Number(page) || 1) - 1) * n;
    res.json({
      counts: Object.fromEntries(
        Object.entries(views).map(([k, v]) => [k, v.length]),
      ),
      total: rows.length,
      services: [
        ...new Set(all.flatMap((j) => j.outputs.map((o) => o.service))),
      ],
      items: rows.slice(offset, offset + n).map((j) => ({
        id: j._id,
        ref: j.ref,
        name: j.name,
        client: j.client,
        bookingId: j.bookingId,
        stage: j.stage,
        progress: Array.from(new Set(j.outputs.map((o) => o.unit))).map(
          (unit) => {
            const lines = j.outputs.filter((o) => o.unit === unit);
            return {
              unit,
              quantity: sum(lines.map((o) => o.quantity)),
              completed: sum(lines.map((o) => o.completed)),
            };
          },
        ),
        overdue: j.overdue,
        due: j.nextDue,
        scope: j.outputs.map((o) => o.name),
        editors: [...new Set(j.tasks.filter(active).map((a) => a.memberName))],
        unassigned: j.unassigned,
      })),
    });
  });
  return router;
}

export { editingProjection, type EditingJob } from './editingModel.js';

export { describe, jobsFor } from './editingPresentation.js';

export { day, jobLookups, linkedJob } from './editingJobs.js';

export { cancelEditing } from './editingMutation.js';
