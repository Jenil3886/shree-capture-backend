import { z } from 'zod';
import {
  permissionInventory,
  permissionSchema,
  type CustomAccess,
} from '../iam/iamRecords.js';
import { templateRole } from '../iam/iamTemplates.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';

export const personalSelection = z.strictObject({
  templates: z.array(z.string().max(64)).max(8),
  baseId: z.string().uuid().optional(),
  revision: z.int().positive().optional(),
  overrides: permissionSchema,
});
type Grants = CustomAccess['grants'];
export type PersonalAccess = z.infer<typeof personalSelection> & {
  liveId?: string;
  decisions?: Decisions;
  base?: { name: string; grants: Grants };
};

export function resolvePersonal(input: PersonalAccess) {
  const roles: { name: string; grants: Grants }[] = input.templates.map(
    (id) => {
      const template = templateRole(id);
      if (!template)
        throw new WorkspaceError(422, 'Choose an available responsibility.');
      return template;
    },
  );
  if (input.base) roles.unshift(input.base);
  if (!roles.length || new Set(input.templates).size !== input.templates.length)
    throw new WorkspaceError(422, 'Choose distinct responsibilities.');
  const grants: Grants = {};
  for (const role of roles) {
    for (const [key, grant] of Object.entries(role.grants)) {
      if (grant.scope === 'none') continue;
      const prior = grants[key];
      if (!prior) {
        grants[key] = { ...grant };
        continue;
      }
      // Never promote a narrower action (e.g. download or export) to all records.
      const wider = prior.scope === 'all' ? prior : grant;
      const other = wider === prior ? grant : prior;
      const merged = { ...wider };
      if (other.scope === wider.scope) {
        for (const [action, allowed] of Object.entries(other))
          if (allowed === true) Object.assign(merged, { [action]: true });
      } else if (other.edit && (key === 'assignments' || key === 'delivery'))
        merged.edit = true;
      grants[key] = merged;
    }
  }
  // An individual decision replaces the entire module, including denied actions.
  const resolved = permissionSchema.safeParse({
    ...grants,
    ...input.overrides,
  });
  if (!resolved.success)
    throw new WorkspaceError(422, 'Review action dependencies and scopes.');
  return { name: roles.map((r) => r.name).join(' + '), grants: resolved.data };
}

// A decision stores only differences from the inherited actions. Keep the
// original scope as a ceiling for grants if the base later broadens.
export type Decisions = Record<
  string,
  {
    scope: Grants[string]['scope'];
    fixedScope: boolean;
    limited?: boolean;
    actions: Record<string, boolean>;
  }
>;

export function decisionsFor(input: PersonalAccess, previous?: PersonalAccess) {
  const inherited = resolvePersonal({ ...input, overrides: {} }).grants;
  const decisions: Decisions = {};
  for (const [key, grant] of Object.entries(input.overrides)) {
    const prior = previous?.decisions?.[key];
    if (
      prior &&
      JSON.stringify(grant) === JSON.stringify(previous?.overrides[key]) &&
      JSON.stringify(input.templates) === JSON.stringify(previous?.templates)
    ) {
      decisions[key] = prior;
      continue;
    }
    const base = inherited[key];
    const actions: Record<string, boolean> = {};
    for (const action of new Set([
      ...Object.keys(grant),
      ...Object.keys(base ?? {}),
      ...Object.keys(prior?.actions ?? {}),
    ])) {
      if (action === 'scope') continue;
      const flag = action as keyof typeof grant;
      const desired = grant[flag] === true;
      if (desired !== !!base?.[flag] || prior?.actions[action] === desired)
        actions[action] = desired;
    }
    decisions[key] = {
      scope: grant.scope,
      limited:
        grant.scope !== 'all' &&
        (base?.scope === 'all' ||
          !!(prior?.limited && prior.scope === grant.scope)),
      fixedScope:
        grant.scope === 'none' ||
        grant.scope !== base?.scope ||
        !!(prior?.fixedScope && prior.scope === grant.scope),
      actions,
    };
  }
  return decisions;
}

// Refresh the display projection atomically with the shared definition. A
// missing prerequisite suspends a grant without forgetting the restriction.
export function synchronize(
  input: PersonalAccess,
  base: NonNullable<PersonalAccess['base']>,
) {
  const inherited = resolvePersonal({ ...input, base, overrides: {} }).grants;
  const overrides: Grants = {};
  for (const [key, decision] of Object.entries(input.decisions ?? {})) {
    const prior = inherited[key];
    const scope =
      decision.limited && (!prior || prior.scope === 'none')
        ? 'none'
        : decision.fixedScope
          ? decision.scope
          : (prior?.scope ?? 'none');
    const grant: Grants[string] = { scope, export: false };
    const module = permissionInventory.find((m) => m.key === key);
    if (!module)
      throw new WorkspaceError(409, 'Review the individual access settings.');
    const enabled = (action: string) => {
      const fixed = decision.actions[action];
      if (fixed === false || scope === 'none') return false;
      if (
        fixed === true &&
        (scope === decision.scope ||
          (action === 'edit' && ['assignments', 'delivery'].includes(key)))
      )
        return true;
      return (
        prior?.scope === scope && prior[action as keyof typeof prior] === true
      );
    };
    grant.export = enabled('export');
    if ('actions' in module) {
      for (const a of module.actions) if (enabled(a.key)) grant[a.key] = true;
      for (let i = 0; i < module.actions.length; i++)
        for (const a of module.actions) {
          if (!grant[a.key]) continue;
          if (
            ('requires' in a && a.requires && !grant[a.requires]) ||
            (!(a.scopes as readonly string[]).includes(scope) &&
              !(
                a.key === 'edit' &&
                ['assignments', 'delivery'].includes(key) &&
                scope === 'all' &&
                grant.details
              ))
          )
            delete grant[a.key];
        }
    }
    overrides[key] = grant;
  }
  const personal = { ...input, base, overrides };
  return { personal, ...resolvePersonal(personal) };
}
