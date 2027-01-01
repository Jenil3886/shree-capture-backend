import { eligibleSlug, type Kind } from './content.js';
import type { Release, ReleaseEntry } from './storage.js';
import { WebsiteError } from './publication.js';

// The initial templates have fixed inbound links and cannot be retired.
const templatePaths = new Set([
  '/',
  '/work',
  '/stories',
  '/about',
  '/enquiry',
  '/packages',
  '/services/wedding-photography',
  '/services/portrait-photography',
  '/story/outdoor-portraits',
  '/story/evening-pheras-udaipur',
  '/story/dawn-on-the-ghats',
  '/story/sunlit-courtyard-haldi',
  '/story/stone-courtyard-artisan',
  '/story/salt-flats-kutch',
  '/story/before-the-baraat-surat',
  '/story/quiet-monasteries-spiti',
  '/story/afternoon-colonnade-portraits',
]);
export function protectedPath(path: string | null) {
  return !path || templatePaths.has(path);
}
function reject(message: string): never {
  throw new WebsiteError(422, 'URL_CONFLICT', message);
}
export function checkRoute(kind: Kind, value?: string) {
  if (
    value !== undefined &&
    (!['service', 'story', 'gallery'].includes(kind) ||
      !eligibleSlug(kind, value))
  )
    reject('Choose an eligible service, story or gallery URL.');
}
export function planRoutes(
  history: NonNullable<Release['history']>,
  before: ReleaseEntry[],
  after: ReleaseEntry[],
  rollback: boolean,
) {
  const available = after.filter(
    (row) =>
      row.path &&
      (!['category', 'gallery'].includes(row.kind) ||
        row.body.presentation?.standalone),
  );
  const current = new Map(available.map((row) => [row.contentId, row]));
  const paths = new Map(available.map((row) => [row.path, row.contentId]));
  if (paths.size !== available.length) reject('Two pages cannot share a URL.');
  const moved = new Map(history.map((item) => [item.from, item.contentId]));
  for (const row of before) {
    if (
      !row.path ||
      row.body.layoutVersion !== 1 ||
      (['category', 'gallery'].includes(row.kind) &&
        !row.body.presentation?.standalone)
    )
      continue;
    const next = current.get(row.contentId);
    if (next?.path === row.path) continue;
    if (
      rollback ||
      protectedPath(row.path) ||
      paths.has(row.path) ||
      !['service', 'story', 'gallery', 'category'].includes(row.kind)
    )
      reject('This release would remove or reuse a protected URL.');
    moved.set(row.path, row.contentId);
  }
  if (moved.size > 4000) reject('Review the retained URL inventory.');
  return [...moved].map(([from, contentId]) => {
    const to = current.get(contentId)?.path ?? null;
    if (
      paths.has(from) ||
      history.some((item) => item.from === from && !item.to && to)
    )
      reject('A historical URL or retired item cannot be reused.');
    return { from, contentId, to };
  });
}
