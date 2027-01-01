import type { Response } from 'express';
import type { ClientSession } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import { verifyCustomWrite } from '../iam/iamRoles.js';
import { customGrant, type CustomAccess } from '../iam/permissionGrants.js';
import type { WorkspaceRole } from '../iam/permissions.js';
import type { Kind } from './content.js';
import { WebsiteError } from './publication.js';

const sectionGrants = {
  page: 'pages',
  home: 'pages',
  about: 'pages',
  enquiry: 'pages',
  packages: 'pages',
  portfolio: 'portfolio',
  category: 'portfolio',
  gallery: 'portfolio',
  service: 'services',
  story: 'stories',
  navigation: 'navigation',
  footer: 'navigation',
} as const;
type Actor = { role: WorkspaceRole; email: string; access?: CustomAccess };
type Capability =
  'view' | 'drafts' | 'preview' | 'create' | 'edit' | 'seo' | 'owner';
export function websiteAccess(actor: Actor, ability: Capability, kind?: Kind) {
  if (actor.role === 'owner') return;
  const grant = customGrant(actor, 'website');
  if (
    grant?.scope === 'all' &&
    ability !== 'owner' &&
    (ability === 'view' || (grant.drafts && grant[ability])) &&
    (!kind || grant[sectionGrants[kind]])
  )
    return;
  throw new WebsiteError(
    403,
    'CMS_FORBIDDEN',
    'Website management permission required.',
  );
}
export function websiteActor(res: Response): Actor {
  return res.locals.workspaceActor;
}

export async function websiteWriteActor(
  c: StudioCollections,
  res: Response,
  session: ClientSession,
): Promise<Actor> {
  const actor = websiteActor(res);
  if (actor.role === 'custom')
    return verifyCustomWrite(
      c,
      session,
      res.locals as Parameters<typeof verifyCustomWrite>[2],
    );
  websiteAccess(actor, 'owner');
  const active = await c.workspaceSessions.findOne(
    {
      _id: res.locals.currentSessionId,
      email: actor.email,
      accountRevision: res.locals.accountRevision,
      expiresAt: { $gt: new Date() },
      replacedAt: { $exists: false },
    },
    { session, projection: { _id: 1 } },
  );
  const owner =
    active &&
    (await c.users.findOne(
      {
        emailNormalized: actor.email,
        role: 'owner',
        revision: res.locals.accountRevision,
        status: { $nin: ['suspended', 'deactivated'] },
      },
      { session, projection: { _id: 1 } },
    ));
  if (!owner)
    throw new WebsiteError(403, 'CMS_FORBIDDEN', 'Your Studio access changed.');
  return actor;
}
