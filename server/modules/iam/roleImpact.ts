import { createHash } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import { permissionInventory, type CustomAccess } from './iamRecords.js';
import { synchronize } from '../auth/personalAccess.js';
import { templateRole } from './iamTemplates.js';
import type { AccessRole } from './iamRoles.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';

type Grants = CustomAccess['grants'];
function permissions(grants: Grants) {
  const result = new Map<string, string>();
  for (const m of permissionInventory) {
    const g = grants[m.key];
    if (!g || g.scope === 'none') continue;
    result.set(
      m.key + '.view',
      m.label +
        ' · ' +
        {
          all: 'All records',
          assigned: 'Assigned records',
          own: 'Own records',
        }[g.scope],
    );
    if (g.export) result.set(m.key + '.export', m.label + ' · Export');
    if ('actions' in m) {
      const enabled = (key: string): boolean => {
        const a = m.actions.find((a) => a.key === key);
        if (!a || !g[a.key]) return false;
        if ('requires' in a && a.requires && !enabled(a.requires)) return false;
        if ('requiresModule' in a && a.requiresModule) {
          const other = grants[a.requiresModule];
          if (
            other?.scope !== 'all' ||
            ('requiresModuleAction' in a &&
              a.requiresModuleAction &&
              !other[a.requiresModuleAction])
          )
            return false;
        }
        return true;
      };
      for (const a of m.actions)
        if (enabled(a.key))
          result.set(m.key + '.' + a.key, m.label + ' · ' + a.label);
    }
  }
  return result;
}

export async function roleImpact(
  c: StudioCollections,
  id: string,
  next: Pick<AccessRole, 'name' | 'grants'>,
  revision: number,
  session?: ClientSession,
) {
  const original = await c.accessRoles.findOne(
    {
      _id: id,
      revision,
      archived: false,
      kind: 'role',
      personal: { $exists: false },
    },
    { session },
  );
  if (!original)
    throw new WorkspaceError(
      409,
      'This role changed. Reload before reviewing access.',
    );
  const dependents = await c.accessRoles
    .find({ 'personal.liveId': id, archived: false }, { session })
    .sort({ _id: 1 })
    .toArray();
  const ids = [id, ...dependents.map((d) => d._id)];
  const accounts = await c.users
    .find(
      { role: 'custom', accessRoleId: { $in: ids } },
      { session, projection: { emailNormalized: 1, name: 1, accessRoleId: 1 } },
    )
    .sort({ _id: 1 })
    .toArray();
  const invitations = await c.workspaceInvitations
    .find(
      { role: 'custom', accessRoleId: { $in: ids }, status: 'pending' },
      { session, projection: { email: 1, accessRoleId: 1 } },
    )
    .sort({ _id: 1 })
    .toArray();
  const previous = permissions(original.grants),
    proposed = permissions(next.grants);
  const removed = [...previous.keys()].filter(
    (k) => previous.get(k) !== proposed.get(k),
  );
  const updates = dependents
    .filter(
      (d) =>
        accounts.some((a) => a.accessRoleId === d._id) ||
        invitations.some((i) => i.accessRoleId === d._id),
    )
    .map((d) => ({
      id: d._id,
      ...synchronize(d.personal!, { name: next.name, grants: next.grants }),
    }));
  const people = accounts.map((a) => {
    const old = dependents.find((d) => d._id === a.accessRoleId) ?? original;
    const updated = updates.find((d) => d.id === a.accessRoleId);
    const after = permissions(updated?.grants ?? next.grants);
    const before = permissions(old.grants);
    const lost = [...before]
      .filter(([k, v]) => after.get(k) !== v)
      .map(([, v]) => v);
    const gained = [...after]
      .filter(([k, v]) => before.get(k) !== v)
      .map(([, v]) => v);
    const retained = removed
      .filter((k) => after.has(k) && before.get(k) === after.get(k))
      .map((k) => {
        const [key, action] = k.split('.');
        const sources =
          updated?.personal.templates
            .map(templateRole)
            .filter((t) => t && permissions(t.grants).has(k))
            .map((t) => t!.name) ?? [];
        const decision = updated?.personal.decisions?.[key];
        if (
          decision?.actions[action] ||
          (action === 'view' && decision?.fixedScope)
        )
          sources.push('Individual grant');
        return (
          after.get(k) +
          ' — ' +
          (sources.join(' + ') || 'Other retained access')
        );
      });
    return {
      id: a._id,
      email: a.emailNormalized,
      name: a.name,
      lost,
      gained,
      retained,
      changed: !!(lost.length || gained.length),
      roleId: a.accessRoleId,
    };
  });
  const pending = invitations.map((i) => i.email);
  const token = createHash('sha256')
    .update(
      JSON.stringify([
        id,
        revision,
        next.name,
        next.grants,
        people,
        invitations,
      ]),
    )
    .digest('hex');
  return { review: { people, pending, token }, updates, ids };
}
