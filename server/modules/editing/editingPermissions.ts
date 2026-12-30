import { customGrant } from '../iam/iamRecords.js';
import { type Op } from './editingValidation.js';

export function canManageEditing(actor: Parameters<typeof customGrant>[0]) {
  const grant = customGrant(actor, 'delivery');
  return grant?.scope === 'all' && grant.details === true;
}

export function mayPerformEditing(
  actor: Parameters<typeof customGrant>[0] & { memberId?: string },
  op: Op,
) {
  const grant = customGrant(actor, 'delivery');
  if (grant && ['start', 'submit'].includes(op.type))
    return !!actor.memberId && grant.edit;
  if (!canManageEditing(actor) || !grant) return false;
  switch (op.type) {
    case 'create': {
      const clients = customGrant(actor, 'clients');
      return (
        grant.create &&
        op.amount === undefined &&
        clients?.scope === 'all' &&
        (!!op.clientId || clients.create)
      );
    }
    case 'details':
    case 'add':
    case 'update':
    case 'file':
      return grant.plan;
    case 'state':
      return op.state === 'Cancelled' ? grant.cancel : grant.plan;
    case 'assign':
    case 'replace':
    case 'release':
      return grant.allocate;
    case 'accept':
    case 'return':
    case 'review':
    case 'approve':
      return grant.approve;
    case 'revise':
      return (
        grant.approve &&
        grant.allocate &&
        op.charge === undefined &&
        op.agreement === undefined
      );
    case 'deliver':
      return grant.deliver && (!op.approval || grant.approve);
    default:
      return false;
  }
}
