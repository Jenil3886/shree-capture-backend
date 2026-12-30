import { permissionInventory, permissionSchema } from './iamRecords.js';
import type { CustomAccess } from './iamRecords.js';

type Grants = CustomAccess['grants'];
type Module = (typeof permissionInventory)[number];
type Key = Module['key'];
type Scope = Grants[string]['scope'];

function view(
  scope: Scope = 'all',
  actions: Partial<Grants[string]> = {},
): Grants[string] {
  return { scope, export: false, ...actions };
}

function full(...keys: Key[]): Grants {
  return Object.fromEntries(
    permissionInventory
      .filter((module) => keys.includes(module.key))
      .map((module) => [
        module.key,
        view('all', {
          ...Object.fromEntries(
            ('actions' in module ? module.actions : [])
              .filter(
                (action) =>
                  action.key !== 'refund' &&
                  (action.scopes as readonly Scope[]).includes('all'),
              )
              .map(({ key }) => [key, true]),
          ),
          export: ['payments', 'expenses', 'profit-loss'].includes(module.key),
        }),
      ]),
  );
}

const sales = full(
  'enquiries',
  'clients',
  'estimates',
  'bookings',
  'calendar',
  'assignments',
  'delivery',
  'members',
);
const accounts = full(
  'payments',
  'documents',
  'team-payments',
  'expenses',
  'profit-loss',
);
const ownActivity = { 'activity-log': view('own') };
const assigned = {
  ...ownActivity,
  dashboard: view('assigned'),
  clients: view('assigned'),
  bookings: view('assigned', { list: true, details: true }),
  calendar: view('assigned'),
  members: view('own', { details: true }),
};
const crew = {
  ...assigned,
  assignments: view('own', { edit: true }),
  'team-payments': view('own', { details: true, download: true }),
};

function template(
  id: string,
  name: string,
  description: string,
  grants: Grants,
) {
  return { id, name, description, grants: permissionSchema.parse(grants) };
}

// Existing template grants are immutable. Publish a new template ID for changed defaults.
export const roleTemplates = [
  template(
    'co-owner',
    'Co-owner',
    'Manage studio operations, website photos and finances. The Owner controls access, recovery and sensitive financial corrections.',
    {
      ...sales,
      ...accounts,
      ...ownActivity,
      ...full('media'),
      dashboard: view(),
    },
  ),
  template(
    'studio-manager',
    'Studio Manager',
    'Manage enquiries, clients, estimates, bookings, schedules and team work. View selected financial records.',
    {
      ...sales,
      ...ownActivity,
      dashboard: view(),
      media: view(),
      payments: view('all', { details: true }),
      documents: view(),
      expenses: view(),
    },
  ),
  template(
    'photographer',
    'Photographer',
    'View and complete assigned shoots and see your own team payments.',
    crew,
  ),
  template(
    'cinematographer',
    'Cinematographer',
    'View and submit assigned video shoots and see your own team payments.',
    crew,
  ),
  template(
    'video-editor',
    'Video Editor',
    'View assigned projects, start and submit editing work, and see your own team payments.',
    {
      ...assigned,
      delivery: view('assigned', { edit: true }),
      'team-payments': view('own', { details: true, download: true }),
    },
  ),
  template(
    'accountant',
    'Accountant',
    'Manage client payments, issued documents, team payments, expenses and financial reporting.',
    {
      ...accounts,
      ...ownActivity,
      dashboard: view(),
      clients: view(),
      estimates: view('all', { list: true, details: true }),
      bookings: view('all', { list: true, details: true }),
    },
  ),
  template(
    'portfolio-editor',
    'Portfolio Editor',
    'Publish website photo placements and open the connected portfolio editor.',
    full('media'),
  ),
  template(
    'freelancer',
    'Freelancer',
    'View and submit your assigned shoots or editing work.',
    {
      ...ownActivity,
      dashboard: view('assigned'),
      calendar: view('assigned'),
      assignments: view('own', { edit: true }),
      delivery: view('assigned', { edit: true }),
    },
  ),
  template(
    'custom',
    'Custom Role',
    'Choose the modules, actions and record scopes for this role.',
    {},
  ),
];

const templateSlots = new Map([
  ['co-owner', 1],
  ['studio-manager', 2],
  ['photographer', 3],
  ['cinematographer', 4],
  ['video-editor', 5],
  ['accountant', 6],
  ['portfolio-editor', 7],
  ['freelancer', 8],
]);
export function templateRole(id: string) {
  const slot = templateSlots.get(id);
  const template = roleTemplates.find((entry) => entry.id === id);
  if (!slot || !template) return;
  const { name, description, grants } = template;
  return {
    _id: '2aa6e341-d355-4a0c-872a-' + String(slot).padStart(12, '0'),
    name,
    description,
    grants,
    kind: 'role' as const,
    revision: 1,
    archived: false,
  };
}

export function isTemplateRole(id: string) {
  return roleTemplates.some(({ id: key }) => templateRole(key)?._id === id);
}
