import { Router } from 'express';
import { z } from 'zod';
import type { StudioCollections } from './database.js';
import { WorkspaceError, blankWorkspace } from './workspaceCommands.js';
import { splits } from './workspaceModel.js';

export const permissionInventory = [
  {
    key: 'dashboard',
    label: 'Dashboard',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    summaryExport: false,
    detail:
      'View upcoming shoot names and dates for the selected scope. Financial totals and client details are excluded.',
  },
  {
    key: 'clients',
    label: 'Clients',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'View associated client names for assigned projects, or the full contact directory with all-records access. Financial and project records require separate access.',
    actions: [
      { key: 'create', scopes: ['all'], label: 'Create clients' },
      { key: 'contact', scopes: ['all'], label: 'Edit client contact details' },
      {
        key: 'edit',
        scopes: ['all'],
        label: 'Update the linked contact when saving an estimate',
      },
    ],
  },
  {
    key: 'enquiries',
    label: 'Enquiries',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'Native details include shoot requests and follow-up notes. Client phone numbers require separate contact directory access.',
    actions: [
      {
        key: 'link',
        scopes: ['all'],
        label: 'Associate an enquiry with an estimate',
        requires: 'details',
      },
      {
        key: 'details',
        scopes: ['assigned', 'all'],
        label: 'View enquiry requests and notes',
      },
      {
        key: 'create',
        scopes: ['all'],
        requires: 'details',
        label: 'Log manual enquiries',
      },
      {
        key: 'followup',
        scopes: ['all'],
        requires: 'details',
        label: 'Update enquiry follow-ups',
      },
    ],
  },
  {
    key: 'estimates',
    label: 'Estimates',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    actions: [
      {
        key: 'share',
        scopes: ['all'],
        requires: 'structured',
        label: 'Generate and rotate secure quotation links',
      },
      {
        key: 'structured',
        scopes: ['all'],
        requires: 'details',
        label: 'Access detailed proposals and their client snapshots',
        requiresModule: 'clients',
      },
      {
        key: 'details',
        scopes: ['assigned', 'all'],
        label: 'View legacy estimate details and prices',
      },
      {
        key: 'create',
        scopes: ['all'],
        label: 'Create legacy estimate drafts',
        requiresModule: 'clients',
        requires: 'details',
      },
      {
        key: 'revise',
        scopes: ['all'],
        label: 'Save legacy estimate revisions',
        requiresModule: 'clients',
        requiresModuleAction: 'edit',
        requires: 'details',
      },
      {
        key: 'issue',
        scopes: ['all'],
        label: 'Issue an immutable legacy quotation',
        requires: 'details',
      },
      {
        key: 'accept',
        scopes: ['all'],
        label: 'Record acceptance of an issued legacy quotation',
        requires: 'details',
      },
      {
        key: 'list',
        scopes: ['assigned', 'all'],
        label: 'View the native estimate list',
      },
    ],
    detail: 'Estimate references for authorized bookings. Prices are excluded.',
  },
  {
    key: 'bookings',
    label: 'Bookings',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    actions: [
      {
        key: 'details',
        scopes: ['assigned', 'all'],
        label: 'View the booking event schedule',
      },
      {
        key: 'convert',
        scopes: ['all'],
        label: 'Create a booking from a recorded estimate acceptance',
        requires: 'details',
      },
      {
        key: 'schedule',
        scopes: ['all'],
        label: 'Reschedule legacy booking events',
        requires: 'details',
      },
      {
        key: 'coverage',
        scopes: ['all'],
        label: 'Update legacy booking coverage',
        requires: 'details',
      },
      {
        key: 'cancel',
        scopes: ['all'],
        label: 'Cancel a legacy booking',
        requires: 'details',
      },
      {
        key: 'complete',
        scopes: ['all'],
        label: 'Complete a booking after delivery',
        requires: 'details',
      },
      {
        key: 'resources',
        scopes: ['all'],
        requires: 'details',
        label:
          'Manage equipment allocations, supplier confirmations and custody for structured bookings',
      },
      {
        key: 'recordEvent',
        scopes: ['all'],
        requires: 'details',
        label: 'Record coverage completion for structured events',
      },
      {
        key: 'list',
        scopes: ['assigned', 'all'],
        label: 'View the native booking list',
      },
    ],
    detail: 'Booking status and date. Payment and pricing data are excluded.',
  },
  {
    key: 'calendar',
    label: 'Calendar',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    actions: [
      {
        key: 'create',
        scopes: ['all'],
        label: 'Create standalone shoots',
        requiresModule: 'clients',
      },
      {
        key: 'schedule',
        scopes: ['all'],
        label: 'Reschedule standalone shoots',
      },
      {
        key: 'release',
        scopes: ['all'],
        label: 'Release legacy crew reservations',
      },
    ],
    detail:
      'Shoot dates. Assigned access includes only the member’s own event assignments.',
  },
  {
    key: 'assignments',
    label: 'Work Assignments',
    scopes: ['own', 'all'],
    nativeScopes: ['own', 'all'],
    detail:
      'Own scope opens native shoot work. Internal notes, history and pay are excluded.',
    actions: [
      {
        key: 'details',
        scopes: ['all'],
        label: 'View the full work assignment schedule and operational plans',
      },
      {
        key: 'plan',
        scopes: ['all'],
        requires: 'details',
        label: 'Create vacancies and edit assignment plans',
      },
      {
        key: 'allocate',
        scopes: ['all'],
        requires: 'details',
        label: 'Assign and reassign crew',
      },
      {
        key: 'approve',
        scopes: ['all'],
        requires: 'details',
        label: 'Confirm reservations and review submitted work',
      },
      {
        key: 'cancel',
        scopes: ['all'],
        requires: 'details',
        label: 'Cancel work assignments',
      },
      {
        key: 'edit',
        scopes: ['own'],
        label: 'Start and submit own shoot work',
      },
    ],
  },
  {
    key: 'delivery',
    label: 'Editing & Delivery',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'Assigned scope opens the native editing queue. Editing permits starting and submitting the member’s own tasks.',
    actions: [
      {
        key: 'details',
        scopes: ['all'],
        label: 'View all editing jobs, work files and review evidence',
      },
      {
        key: 'create',
        scopes: ['all'],
        requires: 'details',
        label: 'Create standalone editing jobs with authorized clients',
        requiresModule: 'clients',
      },
      {
        key: 'plan',
        scopes: ['all'],
        requires: 'details',
        label: 'Manage editing plans, outputs and files',
      },
      {
        key: 'allocate',
        scopes: ['all'],
        requires: 'details',
        label: 'Assign, replace and release editors',
      },
      {
        key: 'approve',
        scopes: ['all'],
        requires: 'details',
        label: 'Review, return and approve editing work',
      },
      {
        key: 'cancel',
        scopes: ['all'],
        requires: 'details',
        label: 'Cancel standalone editing jobs',
      },
      {
        key: 'deliver',
        scopes: ['all'],
        requires: 'details',
        label: 'Record final handoff after approval',
      },
      {
        key: 'edit',
        scopes: ['assigned'],
        label: 'Start and submit assigned editing work',
      },
    ],
  },
  {
    key: 'members',
    label: 'Team Members',
    scopes: ['own', 'all'],
    nativeScopes: ['own', 'all'],
    detail:
      'Professional profiles and business contact information. Account access, pay and Owner notes are excluded.',
    actions: [
      {
        key: 'details',
        scopes: ['own', 'all'],
        label: 'View authorized professional profiles and contact details',
      },
      {
        key: 'create',
        scopes: ['all'],
        requires: 'details',
        label: 'Create a professional profile without granting Studio access',
      },
      {
        key: 'edit',
        scopes: ['own', 'all'],
        requires: 'details',
        label:
          'Update professional profiles. Own scope can only update contact information and availability.',
      },
    ],
  },
  {
    key: 'payments',
    label: 'Payments',
    scopes: ['own', 'assigned', 'all'],
    nativeScopes: ['own', 'assigned', 'all'],
    detail:
      'Sensitive. Assigned scope shows amounts allocated to authorized projects. Own scope shows receipts recorded by the signed-in account.',
    actions: [
      {
        key: 'details',
        scopes: ['own', 'assigned', 'all'],
        label: 'Open the native payments ledger and authorized balances',
      },
      {
        key: 'create',
        scopes: ['all'],
        requires: 'details',
        label: 'Record client collections and unallocated advances',
      },
      {
        key: 'allocate',
        scopes: ['all'],
        requires: 'details',
        label: 'Apply available client funds to authorized balances',
      },
      {
        key: 'edit',
        scopes: ['all'],
        requires: 'details',
        label: 'Edit permitted commercial terms and prepare invoice drafts',
      },
      {
        key: 'issue',
        scopes: ['all'],
        requires: 'details',
        label: 'Issue invoices and account statements',
      },
      {
        key: 'refund',
        scopes: ['all'],
        requires: 'details',
        label: 'Record a refund against an existing receipt',
      },
    ],
  },
  {
    key: 'documents',
    label: 'Document Register',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'View issued document references in the native register. Assigned scope shows metadata tied to assigned bookings. Document contents, payroll papers and downloads require separate access.',
    actions: [
      {
        key: 'details',
        scopes: ['assigned', 'all'],
        label: 'View contents of authorized document snapshots',
      },
      {
        key: 'download',
        scopes: ['assigned', 'all'],
        label: 'Download authorized PDFs or use the Studio print action',
      },
    ],
  },
  {
    key: 'team-payments',
    label: 'Team Payments',
    scopes: ['own', 'all'],
    nativeScopes: ['own', 'all'],
    detail:
      'Sensitive. Own scope shows the linked member’s compensation and disbursements. All scope includes assignment charges, payroll and team advances.',
    actions: [
      {
        key: 'details',
        scopes: ['own', 'all'],
        label: 'View the native team ledger',
      },
      {
        key: 'edit',
        scopes: ['all'],
        requires: 'details',
        label: 'Manage assignment compensation agreements',
      },
      {
        key: 'approve',
        scopes: ['all'],
        requires: 'details',
        label: 'Approve earned compensation',
      },
      {
        key: 'pay',
        scopes: ['all'],
        requires: 'details',
        label: 'Record team disbursements and advances',
      },
      {
        key: 'allocate',
        scopes: ['all'],
        requires: 'details',
        label: 'Apply a team advance to an approved charge',
      },
      {
        key: 'download',
        scopes: ['own', 'all'],
        requires: 'details',
        label: 'View and download authorized team payment documents',
      },
    ],
  },
  {
    key: 'expenses',
    label: 'Expenses',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'Sensitive. Assigned scope shows vendor costs allocated to authorized projects. All scope includes general overhead and vendor liabilities.',
    actions: [
      {
        key: 'create',
        scopes: ['all'],
        label: 'Record a vendor expense or general Studio overhead',
      },
      {
        key: 'pay',
        scopes: ['all'],
        label: 'Record a vendor disbursement and issue its voucher',
      },
    ],
  },
  {
    key: 'profit-loss',
    label: 'Profit & Loss',
    scopes: ['all'],
    nativeScopes: ['all'],
    detail:
      'Sensitive. View the photography financial report, including booking values, collections, costs and overhead.',
    actions: [
      {
        key: 'details',
        scopes: ['all'],
        label: 'View integrated results, cash and costs across all projects',
      },
    ],
    summaryExport: false,
    nativeExport: true,
  },
  {
    key: 'activity-log',
    label: 'Activity Log',
    scopes: ['own'],
    nativeScopes: ['own'],
    detail:
      'View this account’s sign-ins and security events. Other account identities and activity are excluded.',
    summaryExport: false,
  },
  {
    key: 'media',
    label: 'Website Photos',
    scopes: ['all'],
    nativeScopes: ['all'],
    detail: 'View placements and preview public website photos.',
    summaryExport: false,
    actions: [
      {
        key: 'edit',
        scopes: ['all'],
        label: 'Replace and publish website photo placements',
      },
      {
        key: 'manage',
        scopes: ['all'],
        requires: 'edit',
        label: 'Open the connected portfolio editor',
      },
    ],
  },
] as const;

const scopes = z.enum(['none', 'own', 'assigned', 'all']);
const grant = z.strictObject({
  scope: scopes,
  export: z.boolean(),
  edit: z.boolean().optional(),
  contact: z.boolean().optional(),
  refund: z.boolean().optional(),
  plan: z.boolean().optional(),
  allocate: z.boolean().optional(),
  approve: z.boolean().optional(),
  release: z.boolean().optional(),
  create: z.boolean().optional(),
  details: z.boolean().optional(),
  list: z.boolean().optional(),
  followup: z.boolean().optional(),
  link: z.boolean().optional(),
  revise: z.boolean().optional(),
  structured: z.boolean().optional(),
  share: z.boolean().optional(),
  issue: z.boolean().optional(),
  accept: z.boolean().optional(),
  convert: z.boolean().optional(),
  schedule: z.boolean().optional(),
  coverage: z.boolean().optional(),
  cancel: z.boolean().optional(),
  complete: z.boolean().optional(),
  deliver: z.boolean().optional(),
  pay: z.boolean().optional(),
  download: z.boolean().optional(),
  manage: z.boolean().optional(),
  resources: z.boolean().optional(),
  recordEvent: z.boolean().optional(),
});
const modules = new Map<string, (typeof permissionInventory)[number]>(
  permissionInventory.map((module) => [module.key, module]),
);
export const permissionSchema = z
  .record(z.string(), grant)
  .superRefine((grants, ctx) => {
    for (const [key, entry] of Object.entries(grants)) {
      const module = modules.get(key);
      if (
        !module ||
        (entry.export &&
          'summaryExport' in module &&
          module.summaryExport === false &&
          !('nativeExport' in module && module.nativeExport)) ||
        (
          [
            'edit',
            'contact',
            'refund',
            'plan',
            'allocate',
            'approve',
            'release',
            'create',
            'details',
            'followup',
            'list',
            'link',
            'revise',
            'structured',
            'share',
            'issue',
            'accept',
            'convert',
            'schedule',
            'coverage',
            'cancel',
            'complete',
            'deliver',
            'pay',
            'download',
            'manage',
            'resources',
            'recordEvent',
          ] as const
        ).some(
          (action) =>
            entry[action] &&
            !(
              'actions' in module &&
              module.actions.some(
                (option) =>
                  option.key === action &&
                  ((option.scopes as readonly string[]).includes(entry.scope) ||
                    (action === 'edit' &&
                      (key === 'assignments' || key === 'delivery') &&
                      entry.scope === 'all' &&
                      entry.details)) &&
                  (!('requires' in option) ||
                    !option.requires ||
                    entry[option.requires]),
              )
            ),
        ) ||
        (key === 'enquiries' &&
          (entry.create || entry.followup) &&
          !entry.details) ||
        (entry.scope === 'none'
          ? entry.export
          : !(module.scopes as readonly string[]).includes(entry.scope))
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'Unsupported permission or scope.',
        });
      }
    }
  });
type Grants = z.infer<typeof permissionSchema>;

export function authorize(grants: unknown) {
  const parsed = permissionSchema.safeParse(grants);
  return parsed.success ? parsed.data : undefined;
}

export type CustomAccess = { grants: Grants };

export function customGrant(
  actor: { role: string; access?: CustomAccess },
  key: string,
) {
  const grants = actor.role === 'custom' ? actor.access?.grants : undefined;
  return grants && Object.hasOwn(grants, key) ? grants[key] : undefined;
}

type Actor = {
  email: string;
  accountId: string;
  memberId: string;
  access: CustomAccess;
};
type Row = {
  id: string;
  title: string;
  status?: string;
  date?: string;
  amountPaise?: number;
};
const workStatuses = [
  'Confirmed',
  'In progress',
  'Submitted',
  'Completed',
] as const;

async function scopedRows(
  c: StudioCollections,
  actor: Actor,
  key: string,
  scope: z.infer<typeof scopes>,
): Promise<Row[]> {
  const all = scope === 'all';
  const own = scope === 'own';
  if (key === 'team-payments') {
    const entries = await c.teamLedger
      .find(
        {
          ...(own ? { member: actor.memberId } : {}),
          $or: [
            { 'op.type': 'pay' },
            {
              'op.type': 'reverse',
              'op.kind': { $in: ['Correction', 'Refund'] },
            },
          ],
        },
        {
          projection: {
            _id: 1,
            at: 1,
            'op.type': 1,
            'op.date': 1,
            'op.amount': 1,
            'op.kind': 1,
          },
        },
      )
      .toArray();
    return entries.flatMap(({ _id, at, op }) => {
      if (op.type === 'pay')
        return [
          {
            id: _id,
            title: 'Team payment',
            date: op.date,
            amountPaise: op.amount,
          },
        ];
      if (op.type === 'reverse')
        return [
          {
            id: _id,
            title: op.kind,
            date: at.slice(0, 10),
            amountPaise: -op.amount,
          },
        ];
      return [];
    });
  }
  const assignments = await c.workAssignments
    .find(
      all && key === 'assignments'
        ? {}
        : { memberId: actor.memberId, status: { $in: workStatuses } },
      { projection: { _id: 1, project: 1, scope: 1, status: 1 } },
    )
    .toArray();
  if (key === 'assignments')
    return assignments.map(({ _id, project, status }) => ({
      id: _id,
      title: project,
      status,
    }));

  if (key === 'members') {
    const members = await c.teamMembers
      .find(own ? { _id: actor.memberId } : {}, {
        projection: { _id: 1, name: 1, active: 1 },
      })
      .toArray();
    return members.map(({ _id, name, active }) => ({
      id: _id,
      title: name,
      status: active ? 'Active' : 'Inactive',
    }));
  }

  const ids = new Set(
    assignments
      .filter((assignment) => assignment.scope.kind === 'booking')
      .map((assignment) => assignment.scope.projectId),
  );
  const events = new Set(
    assignments.map((assignment) =>
      JSON.stringify([
        assignment.scope.kind,
        assignment.scope.projectId,
        assignment.scope.eventId ??
          (assignment.scope.kind === 'shoot'
            ? assignment.scope.projectId
            : null),
      ]),
    ),
  );
  if (key === 'delivery') {
    const editingIds = assignments
      .filter((entry) => entry.scope.kind === 'editing')
      .map((entry) => entry.scope.projectId);
    const jobs = await c.editingJobs
      .find(all ? {} : { _id: { $in: editingIds } }, {
        projection: { _id: 1, name: 1, due: 1, state: 1 },
      })
      .toArray();
    return jobs.map(({ _id, name, due, state }) => ({
      id: _id,
      title: name,
      date: due,
      status: state,
    }));
  }

  const data =
    (await c.workspaceData.findOne({ _id: 'studio' }))?.data ??
    blankWorkspace();
  const bookings = data.bookings.filter(
    (booking) => all || ids.has(booking.id),
  );
  const bookingIds = new Set(bookings.map((booking) => booking.id));
  const estimateIds = new Set(bookings.map((booking) => booking.estimateId));
  const clientIds = new Set(bookings.map((booking) => booking.clientId));
  switch (key) {
    case 'clients':
      return data.clients
        .filter((client) => all || clientIds.has(client.id))
        .map(({ id, name }) => ({ id, title: name }));
    case 'enquiries':
      return data.leads
        .filter(
          (lead) =>
            all || (lead.estimateId && estimateIds.has(lead.estimateId)),
        )
        .map(({ id, source, followup }) => ({
          id,
          title: source,
          date: followup,
        }));
    case 'estimates':
      return data.quotes
        .filter((estimate) => all || estimateIds.has(estimate.id))
        .map(({ id, number, accepted }) => ({
          id,
          title: number || 'Estimate',
          status: accepted ? 'Accepted' : 'Open',
        }));
    case 'bookings':
      return bookings.map(({ id, date, status }) => ({
        id,
        title: 'Booking ' + id,
        date,
        status,
      }));
    case 'calendar':
      return [
        ...data.shoots.filter(
          (shoot) =>
            all || events.has(JSON.stringify(['shoot', shoot.id, shoot.id])),
        ),
        ...bookings.flatMap((booking) =>
          booking.events.filter(
            (event) =>
              all ||
              events.has(JSON.stringify(['booking', booking.id, event.id])),
          ),
        ),
      ].map(({ id, name, date }) => ({ id, title: name, date }));
    case 'payments':
      return data.payments.flatMap((payment) => {
        if (
          own &&
          payment.actor !== actor.accountId &&
          payment.actor !== actor.email
        )
          return [];
        const allocations = splits(payment);
        if (all || own)
          return [
            {
              id: payment.id,
              title: payment.kind,
              date: payment.date,
              amountPaise: Math.round(payment.amount * 100),
            },
          ];
        const visible = allocations.filter((allocation) =>
          bookingIds.has(allocation.project),
        );
        return visible.length
          ? [
              {
                id: payment.id,
                title: payment.kind,
                date: payment.date,
                amountPaise: visible.reduce(
                  (sum, allocation) => sum + allocation.paise,
                  0,
                ),
              },
            ]
          : [];
      });
    case 'documents':
      return data.documents
        .filter(
          (doc) =>
            all ||
            (doc.bookingId
              ? bookingIds.has(doc.bookingId)
              : !!doc.estimateId && estimateIds.has(doc.estimateId)),
        )
        .map(({ id, number, kind, date }) => ({
          id,
          title: number,
          status: kind,
          date,
        }));
    case 'expenses':
      return data.expenses
        .filter((expense) => all || bookingIds.has(expense.bookingId))
        .map(({ id, category, total, date }) => ({
          id,
          title: category,
          amountPaise: Math.round(total * 100),
          date,
        }));
    default:
      return [];
  }
}

export function scopedRecordRoutes(c: StudioCollections) {
  const router = Router();
  router.get('/:module', async (req, res) => {
    const key = req.params.module;
    const actor: Actor | undefined = res.locals.workspaceActor;
    const grant =
      modules.has(key) &&
      !['dashboard', 'activity-log', 'profit-loss', 'media'].includes(key) &&
      actor?.access &&
      Object.hasOwn(actor.access.grants, key)
        ? actor.access.grants[key]
        : undefined;
    if (!actor || !grant || grant.scope === 'none')
      throw new WorkspaceError(
        403,
        'This module is unavailable to your account.',
      );
    const input = z
      .strictObject({
        id: z.string().max(150).optional(),
        q: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        export: z.literal('1').optional(),
      })
      .safeParse(req.query);
    if (!input.success)
      throw new WorkspaceError(422, 'Check the search and page.');
    if (input.data.export && !grant.export)
      throw new WorkspaceError(403, 'Your role cannot export these records.');
    const rows = await scopedRows(c, actor, key, grant.scope);
    const { id, page, q = '' } = input.data;
    const search = q.toLowerCase();
    const filtered = rows.filter(
      (row) =>
        (!id || row.id === id) &&
        (!search || row.title.toLowerCase().includes(search)),
    );
    if (id && !filtered.length)
      throw new WorkspaceError(404, 'Record not found.');
    res.set('Cache-Control', 'private, no-store');
    if (input.data.export) {
      res.attachment(key + '.json').json(filtered);
      return;
    }
    res.json({
      items: filtered.slice((page - 1) * 30, page * 30),
      total: filtered.length,
    });
  });
  router.use(
    (
      error: unknown,
      _req: import('express').Request,
      res: import('express').Response,
      next: import('express').NextFunction,
    ) => {
      if (error instanceof WorkspaceError) {
        res
          .set('Cache-Control', 'private, no-store')
          .status(error.status)
          .json({ message: error.message });
        return;
      }
      next(error);
    },
  );
  return router;
}
