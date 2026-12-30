import { randomUUID as uid } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import type { Assignment } from '../assignments/assignments.js';
import type { StudioData } from '../workspace/workspaceModel.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';
import { type Op } from './editingValidation.js';
import { type EditingJob, type Log } from './editingModel.js';
import { active, describe, progress } from './editingPresentation.js';
import { newOutput, day } from './editingJobs.js';

export const fail = (message: string, status = 422): never => {
  throw new WorkspaceError(status, message);
};

export function requireValue<T>(x: T | undefined | null): T {
  if (!x) return fail('Record not found.', 404);
  return x;
}

export function record(
  j: EditingJob,
  actor: string,
  message: string,
  other: Partial<Log> = {},
) {
  j.history.push({ actor, message, at: new Date().toISOString(), ...other });
}

function move(
  a: Assignment,
  status: Assignment['status'],
  actor: string,
  message: string,
) {
  a.status = status;
  a.revision++;
  a.history.push({ actor, status, message, at: new Date() });
}

export async function cancelEditing(
  c: StudioCollections,
  session: ClientSession,
  bookingId: string,
  actor: string,
  reason: string,
) {
  const j = await c.editingJobs.findOne({ bookingId }, { session });
  if (!j) return;
  j.state = 'Cancelled';
  j.revision++;
  record(j, actor, 'Booking cancelled · ' + reason);
  await c.editingJobs.replaceOne({ _id: j._id }, j, { session });
  await c.workspaceAudit.insertOne(
    {
      actor,
      action: 'editing.booking.cancel',
      target: j.ref,
      category: 'business',
      projectId: j._id,
      timestamp: new Date(),
      result: 'success',
    },
    { session },
  );
  for (const a of await c.workAssignments
    .find({ 'scope.projectId': j._id }, { session })
    .toArray())
    if (active(a)) {
      move(a, 'Cancelled', actor, reason);
      await c.workAssignments.replaceOne({ _id: a._id }, a, { session });
    }
}

export async function update(
  c: StudioCollections,
  session: ClientSession,
  data: StudioData,
  j: EditingJob,
  tasks: Assignment[],
  op: Exclude<Op, { type: 'create' }>,
  actor: string,
  editor?: string,
) {
  const booking = j.bookingId
    ? requireValue(data.bookings.find((b) => b.id === j.bookingId))
    : undefined;
  if (booking?.acceptedOn && ['add', 'update', 'remove'].includes(op.type))
    fail('Accepted deliverables require an amendment.');
  if (booking && booking.status !== 'Confirmed') fail('Booking is closed.');
  if (j.state === 'Cancelled') fail('Job cancelled.');
  if (op.type === 'state') {
    if (
      op.state === j.state ||
      (op.state === 'Active' && j.state !== 'On hold') ||
      (op.state === 'Cancelled' && booking)
    )
      fail('Use the booking to cancel linked work.');
    if (describe(j, data, tasks).stage === 'Delivered')
      fail('Job already delivered.');
    j.state = op.state;
    if (j.state === 'Cancelled')
      for (const a of tasks)
        if (active(a)) move(a, 'Cancelled', actor, op.reason);
    record(j, actor, j.state + ' · ' + op.reason);
    return;
  }
  if (j.state !== 'Active') fail('Resume the job first.');
  if (op.type === 'details') {
    const { name, brief, priority, due, external } = op;
    record(j, actor, 'Job details updated · ' + (due || 'No deadline'), {
      details: { previousDue: j.due },
    });
    Object.assign(j, { name, brief, priority, due, external });
    for (const a of tasks)
      if (active(a) && a.project !== name) {
        a.project = name;
        move(a, a.status, actor, 'Project renamed');
      }
    return;
  }
  if (op.type === 'terms')
    return fail('Use Billing to update the commercial agreement.', 409);
  if (op.type === 'add') {
    if (j.outputs.length >= 100) fail('This job already has 100 outputs.');
    const o = newOutput(op.spec);
    j.outputs.push(o);
    record(j, actor, 'Added ' + o.name, { output: o.id });
    return;
  }
  const o = requireValue(j.outputs.find((o) => o.id === op.output));
  const log = (message: string, fields: Partial<Log> = {}) =>
    record(j, actor, o.name + ' · ' + message, { output: o.id, ...fields });
  const info = progress(o, tasks);
  if (info.stage === 'Delivered')
    fail('This output has already been delivered.');
  if (op.type === 'update') {
    if (op.spec.quantity < o.quantity - info.free)
      fail('Release allocated units first.');
    if (
      o.quantity !== info.free &&
      (op.spec.service !== o.service || op.spec.unit !== o.unit)
    )
      fail('Keep the service and unit of allocated work.');
    if (o.batches.length) fail('Use a revision for accepted work.');
    if (op.selected !== undefined && booking) {
      const original = booking.deliverables.find((d) => d.id === o.id);
      if (original) {
        o.selected = op.selected;
        original.selected = op.selected;
        log('Selected photos · ' + op.selected);
      }
    }
    Object.assign(o, op.spec);
    log('Scope updated');
    return;
  }
  if (op.type === 'file') {
    if (op.received > day() || (op.expiry && op.expiry < op.received))
      fail('Check receipt and expiry dates.');
    const { kind, url, label, received, expiry } = op;
    o.files.push({ kind, url, label, received, expiry, by: actor });
    log(kind + ' added · ' + label);
    return;
  }
  async function assign(
    member: string,
    quantity: number,
    due: string,
    batch?: string,
    previousId?: string,
    instructions = o.instructions,
  ) {
    const m = requireValue(
      data.settings.team.find((m) => m.id === member && !m.inactive),
    );
    if (o.start && due < o.start) fail('Deadline precedes the start date.');
    const name =
      (await c.teamMembers.findOne({ _id: m.id }, { session }))?.name || m.name;
    const a: Assignment = {
      _id: uid(),
      revision: 0,
      scope: { kind: 'editing', projectId: j._id, eventId: o.id },
      project: j.name,
      role: o.service,
      leadMinutes: 0,
      memberId: m.id,
      memberName: name,
      notes: '',
      responsibilities: instructions,
      previousId,
      status: 'Confirmed',
      intervals: [],
      history: [],
      editing: {
        quantity,
        due,
        batch,
        accepted: 0,
        submitted: 0,
        name: o.name,
        unit: o.unit,
      },
    };
    move(
      a,
      'Confirmed',
      actor,
      'Assigned ' + quantity + ' ' + o.unit + ' to ' + name,
    );
    tasks.push(a);
    log(
      (batch ? 'Revision assigned to ' : 'Assigned to ') +
        name +
        ' · ' +
        quantity +
        ' ' +
        o.unit,
      { batch, details: { task: a._id, due } },
    );
    return a;
  }
  if (op.type === 'assign') {
    if (op.quantity > info.free)
      fail('Quantity exceeds remaining unassigned work.');
    await assign(op.member, op.quantity, op.due);
    return;
  }
  if ('task' in op) {
    const a = requireValue(
      tasks.find((a) => a._id === op.task && a.scope.eventId === o.id),
    );
    const e = requireValue(a.editing);
    if (editor && a.memberId !== editor)
      fail('Only your own assignment is available.', 403);
    if (!active(a)) fail('Assignment closed.');
    const remaining = e.quantity - e.accepted;
    const change = (status: Assignment['status'], message: string) => {
      move(a, status, actor, message);
      log(a.memberName + ' · ' + message, {
        details: { task: a._id, preview: e.preview },
      });
    };
    if (op.type === 'replace' || op.type === 'release') {
      if (e.submitted) fail('Accept or return submitted work first.');
      if (op.type === 'replace') {
        if (a.memberId === op.member) fail('Choose a different editor.');
        const next = await assign(
          op.member,
          remaining,
          op.due,
          e.batch,
          a._id,
          a.responsibilities,
        );
        a.nextId = next._id;
        change(
          'Replaced',
          'Reassigned to ' + next.memberName + ' · ' + op.reason,
        );
      } else {
        if (e.batch) fail('Reassign this revision instead.');
        change('Cancelled', 'Released · ' + op.reason);
      }
      return;
    }
    if (op.type === 'start') {
      if (a.status !== 'Confirmed') fail('Work has already started.');
      change('In progress', 'Editing started');
      return;
    }
    if (op.type === 'submit') {
      if (
        e.submitted ||
        op.quantity > remaining ||
        (e.batch && op.quantity !== remaining)
      )
        fail('Check remaining or pending quantity.');
      e.submitted = op.quantity;
      e.preview = op.preview;
      change('Submitted', 'Submitted ' + op.quantity + ' · ' + op.notes);
      return;
    }
    if (!e.submitted || a.status !== 'Submitted')
      fail('Only submitted work can be reviewed.');
    if (op.type === 'return') {
      e.submitted = 0;
      a.responsibilities = op.reason;
      change('In progress', 'Returned · ' + op.reason);
      return;
    }
    if (op.quantity > e.submitted || (e.batch && op.quantity !== e.submitted))
      fail('Invalid acceptance quantity.');
    if (e.batch) {
      const b = requireValue(
        o.batches.find(
          (b) => b.id === e.batch && b.stage === 'Revision required',
        ),
      );
      b.stage = 'Accepted';
      b.preview = e.preview;
      b.task = a._id;
      log('Revision accepted · ' + a.memberName, {
        batch: b.id,
        version: b.version,
      });
    } else {
      const key = uid();
      o.batches.push({
        id: key,
        quantity: op.quantity,
        version: 1,
        task: a._id,
        stage: 'Accepted',
        preview: e.preview,
      });
      log('Batch accepted · ' + op.quantity + ' ' + o.unit, {
        batch: key,
        version: 1,
      });
    }
    e.submitted -= op.quantity;
    e.accepted += op.quantity;
    change(
      e.submitted
        ? 'Submitted'
        : e.accepted === e.quantity
          ? 'Completed'
          : 'In progress',
      'Accepted ' + op.quantity + ' ' + o.unit,
    );
    return;
  }
  const b = requireValue(o.batches.find((b) => b.id === op.batch));
  if (b.stage === 'Delivered' || b.stage === 'Revision required')
    fail('Batch is closed or awaiting revision.');
  const ctx = { batch: b.id, version: b.version };
  if (op.type === 'review') {
    if (b.approval) fail('Open a revision to replace approved work.');
    b.stage = 'Client review';
    b.preview = op.preview || b.preview;
    log('Client review · ' + op.reason, {
      ...ctx,
      details: { preview: b.preview },
    });
    return;
  }
  if (op.type === 'revise') {
    log('Revision requested · ' + op.reason, {
      ...ctx,
      agreement:
        op.charge !== undefined ? op.agreement || 'Proposed' : undefined,
      charge: op.charge,
      details: { preview: b.preview, approval: b.approval, due: op.due },
    });
    b.version++;
    b.stage = 'Revision required';
    delete b.approval;
    delete b.preview;
    await assign(op.member, b.quantity, op.due, b.id, undefined, op.reason);
    return;
  }
  const approval = op.type === 'approve' ? op : op.approval;
  if (approval) {
    if (b.approval || approval.approvedOn > day())
      fail('Check the approval date or existing approval.');
    const { approver, approvedOn, method } = approval;
    b.approval = { approver, approvedOn, method };
    b.stage = 'Approved';
    log('Approved by ' + approver + ' · ' + approvedOn + ' · ' + method, ctx);
  }
  if (op.type === 'deliver') {
    const dependency = o.workflow?.source.deadline?.anchor;
    if (
      dependency &&
      ['dependency', 'selections'].includes(dependency) &&
      !o.workflow?.trigger
    )
      fail('The owner must record the agreed client input before handoff.');
    if (o.workflow?.trigger && op.delivered < o.workflow.trigger)
      fail('Delivery precedes the recorded input.');
    if (
      !b.approval ||
      op.delivered < b.approval.approvedOn ||
      op.delivered > day() ||
      (!op.final && !op.offline)
    )
      fail(
        'Record approval, a valid date and a final link or offline handoff.',
      );
    const { recipient, delivered, final, offline } = op;
    b.delivery = { recipient, delivered, final, offline };
    b.stage = 'Delivered';
    log('Delivered ' + b.quantity + ' to ' + recipient + ' · ' + delivered, {
      ...ctx,
      details: b.delivery,
    });
  }
}
