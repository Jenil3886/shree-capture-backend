import { z } from 'zod';
import { permissionInventory } from './permissionInventory.js';

export const scopes = z.enum(['none', 'own', 'assigned', 'all']);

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
  drafts: z.boolean().optional(),
  preview: z.boolean().optional(),
  pages: z.boolean().optional(),
  portfolio: z.boolean().optional(),
  services: z.boolean().optional(),
  stories: z.boolean().optional(),
  navigation: z.boolean().optional(),
  seo: z.boolean().optional(),
  upload: z.boolean().optional(),
  metadata: z.boolean().optional(),
  collections: z.boolean().optional(),
  crop: z.boolean().optional(),
  replace: z.boolean().optional(),
});

export const modules = new Map<string, (typeof permissionInventory)[number]>(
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
            'drafts',
            'preview',
            'pages',
            'portfolio',
            'services',
            'stories',
            'navigation',
            'seo',
            'upload',
            'metadata',
            'collections',
            'crop',
            'replace',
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
