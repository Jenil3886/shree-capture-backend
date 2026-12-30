// This allowlist admits requests to the native handlers. Each handler still
// checks the operation, effective grant and record scope.
const readRoutes = [
  /^\/my-work$/,
  /^\/assignments(?:\/(?:schedule|availability|project\/[\da-f-]{36}|[\da-f-]{36}))?$/i,
  /^\/editing(?:\/(?:workload\/[\da-f-]{36}|[a-z0-9_-]{1,160}))?$/i,
  /^\/(?:clients|members)(?:\/[a-z0-9_-]{1,160})?$/i,
  /^\/operations\/(?:calendar|dashboard|assignments|projects|delivery)$/i,
  /^\/sales\/(?:enquiries|estimates|estimate|bookings(?:\/[a-z0-9_-]{1,160})?)$/i,
  /^\/(?:billing|audit|document-register|reports|team-payments)$/i,
  /^\/(?:documents|team-payments)\/[a-z0-9-]{1,160}$/i,
  /^\/structured-estimates\/(?:defaults|catalog|status|versions\/[a-z0-9-]{1,160}(?:\/\d+)?)$/i,
  /^\/quotations\/(?:status|[\da-f-]{36}(?:\/\d+\/pdf)?)$/i,
] as const;

const postRoutes = [
  /^\/(?:assignments|editing|billing|team-payments|commands|members)$/i,
  /^\/clients\/options$/i,
  /^\/team\/sessions\/revoke-all$/i,
  /^\/structured-estimates\/(?:draft|calculate|versions)$/i,
  /^\/quotations\/(?:operations|preview|issue|share)$/i,
] as const;

const memberProfile = /^\/members\/[a-z0-9_-]{1,160}$/i;

export function isDelegatedWorkspaceRoute(method: string, path: string) {
  const target = path.replace(/\/$/, '');
  switch (method) {
    case 'GET':
      return readRoutes.some((route) => route.test(target));
    case 'POST':
      return postRoutes.some((route) => route.test(target));
    case 'PUT':
      return (
        target.toLowerCase() !== '/members/catalogue' &&
        memberProfile.test(target)
      );
    default:
      return false;
  }
}
