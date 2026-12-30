import type { Assignment } from '../assignments/assignments.js';
import type { StudioData } from '../workspace/workspaceModel.js';
import { type Output, type EditingJob } from './editingModel.js';
import { day, jobLookups, linkedJob } from './editingJobs.js';

export const active = (a: Assignment) =>
  !['Replaced', 'Cancelled', 'Completed'].includes(a.status);

export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function progress(o: Output, tasks: Assignment[]) {
  const work = tasks.filter((a) => a.scope.eventId === o.id && active(a));
  const historical = o.legacy?.stage === 'Delivered';
  const completed = historical
    ? o.quantity
    : sum(o.batches.map((b) => b.quantity));
  const delivered = historical
    ? o.quantity
    : sum(
        o.batches.filter((b) => b.stage === 'Delivered').map((b) => b.quantity),
      );
  const free =
    o.quantity -
    completed -
    sum(
      work
        .filter((a) => !a.editing!.batch)
        .map((a) => a.editing!.quantity - a.editing!.accepted),
    );
  const stage =
    historical || (o.quantity > 0 && delivered === o.quantity)
      ? 'Delivered'
      : o.batches.some((b) => b.stage === 'Revision required')
        ? 'Revision required'
        : work.some((a) => a.status === 'Submitted')
          ? 'Internal review'
          : o.batches.some((b) => b.stage === 'Client review')
            ? 'Client review'
            : o.batches.some((b) => b.stage === 'Approved')
              ? 'Ready for delivery'
              : completed === o.quantity && completed
                ? 'Accepted'
                : work.some((a) => a.status === 'In progress') || completed
                  ? 'In editing'
                  : work.length
                    ? 'Assigned'
                    : o.files.some((f) => f.kind === 'Source')
                      ? 'Ready for editing'
                      : o.legacy
                        ? o.legacy.stage
                        : 'Awaiting source files';
  return { completed, delivered, free, stage };
}

export function describe(
  j: EditingJob,
  data: StudioData,
  tasks: Assignment[],
  editor?: string,
  names?: Map<string, string>,
) {
  const rows = tasks.filter(
    (a) =>
      a.scope.kind === 'editing' &&
      a.scope.projectId === j._id &&
      (!editor || (a.memberId === editor && active(a))),
  );
  const outputs = j.outputs
    .filter((o) => !editor || rows.some((a) => a.scope.eventId === o.id))
    .map((o) => {
      const info = progress(o, tasks);
      if (!editor) return { ...o, ...info };
      const own = rows.filter((a) => a.scope.eventId === o.id);
      return {
        id: o.id,
        name: o.name,
        service: o.service,
        unit: o.unit,
        duration: o.duration,
        pages: o.pages,
        size: o.size,
        start: o.start,
        due: o.due,
        instructions: o.instructions,
        source: o.source,
        reference: o.reference,
        workflow: o.workflow,
        legacy: undefined,
        selected: undefined,
        batches: [],
        files: o.files
          .filter((f) => ['Reference', 'Source'].includes(f.kind))
          .map(({ kind, url, label, received, expiry }) => ({
            kind,
            url,
            label,
            received,
            expiry,
            by: '',
          })),
        ...info,
        free: 0,
        delivered: 0,
        quantity: sum(own.map((a) => a.editing!.quantity)),
        completed: sum(own.map((a) => a.editing!.accepted)),
        stage: own.some((a) => a.status === 'Submitted')
          ? 'Internal review'
          : own.some((a) => a.status === 'In progress')
            ? 'In editing'
            : 'Assigned',
      };
    });
  const finished =
    !!outputs.length && outputs.every((o) => o.stage === 'Delivered');
  const stage =
    j.state !== 'Active'
      ? j.state
      : finished
        ? 'Delivered'
        : [
            'Revision required',
            'Internal review',
            'Client review',
            'In editing',
            'Assigned',
            'Awaiting source files',
            'Accepted',
            'Ready for delivery',
            'Ready for editing',
            'Design sent',
            'Approved',
            'Printing',
            'Selections ready',
          ].find((s) => outputs.some((o) => o.stage === s)) || 'Job received';
  const due =
    [
      j.due,
      ...outputs.filter((o) => o.stage !== 'Delivered').map((o) => o.due),
      ...rows.filter(active).map((a) => a.editing!.due),
    ]
      .filter(Boolean)
      .sort()[0] || '';
  return {
    ...(editor
      ? {
          _id: j._id,
          ref: j.ref,
          name: j.name,
          priority: j.priority,
          due: j.due,
          created: j.created,
          revision: j.revision,
          state: j.state,
          amount: undefined,
          brief: '',
          external: '',
          clientId: '',
          bookingId: undefined,
          history: [],
          repeat: undefined,
        }
      : { ...j, amount: j.amount ?? undefined }),
    client: editor
      ? ''
      : (names
          ? names.get(j.clientId)
          : data.clients.find((c) => c.id === j.clientId)?.name) || '',
    outputs,
    stage,
    nextDue: due,
    overdue: !!due && due < day() && j.state === 'Active' && !finished,
    unassigned:
      j.state === 'Active' &&
      outputs.some(
        (o) => o.stage !== 'Delivered' && (o.free > 0 || !o.quantity),
      ),
    completed: sum(outputs.map((o) => o.completed)),
    quantity: sum(outputs.map((o) => o.quantity)),
    tasks: editor
      ? rows.map((a) => ({
          _id: a._id,
          revision: a.revision,
          scope: {
            kind: 'editing' as const,
            projectId: a.scope.projectId,
            eventId: a.scope.eventId!,
          },
          project: a.project,
          role: a.role,
          leadMinutes: a.leadMinutes,
          responsibilities: a.responsibilities,
          memberId: a.memberId,
          memberName: a.memberName,
          status: a.status,
          intervals: [],
          editing: a.editing && {
            name: a.editing.name,
            unit: a.editing.unit,
            quantity: a.editing.quantity,
            due: a.editing.due,
            batch: a.editing.batch,
            submitted: a.editing.submitted,
            accepted: a.editing.accepted,
            preview: a.editing.preview,
          },
          history: [],
          notes: '',
          previousId: undefined,
        }))
      : rows,
  };
}

export function jobsFor(data: StudioData, stored: EditingJob[]) {
  const index = jobLookups(data);
  const keys = new Set(stored.map((j) => j.bookingId));
  return [
    ...stored,
    ...data.bookings
      .filter((b) => !keys.has(b.id))
      .map((b) => linkedJob(data, b, index)),
  ];
}
