import type { Db } from 'mongodb';
import { websiteCollections } from './storage.js';
import {
  knownLink,
  linksOf,
  mediaOf,
  pathFor,
  type DraftBody,
  type Kind,
} from './content.js';
import { WebsiteError } from './publication.js';
import { resolveMedia } from './media.js';

type RecordView = {
  contentId: string;
  slug: string;
  kind: Kind;
  body: DraftBody;
  revision: number;
};
export async function seoInventory(
  db: Db,
  active: boolean,
  offset: number,
  search: string,
) {
  const c = websiteCollections(db);
  const state = await c.state.findOne({ _id: 'website' });
  const release = state?.active
    ? await c.releases.findOne({ _id: state.active })
    : null;
  const published =
    active && release
      ? await c.entries.find({ releaseId: release._id }).limit(1001).toArray()
      : [];
  let records: RecordView[] = published;
  if (!active) {
    const heads = await c.heads
      .find({ status: 'draft' })
      .sort({ _id: 1 })
      .limit(1001)
      .toArray();
    if (heads.length > 1000)
      throw new WebsiteError(
        422,
        'SEO_LIMIT',
        'Review the draft inventory limit of 1,000 records.',
      );
    const revisions = heads.length
      ? await c.revisions
          .find({
            $or: heads.map((h) => ({ contentId: h._id, revision: h.revision })),
          })
          .limit(1000)
          .toArray()
      : [];
    const byId = new Map(revisions.map((r) => [r.contentId, r]));
    records = heads.flatMap((h) => {
      const revision = byId.get(h._id);
      return revision ? [{ ...revision, kind: h.kind, slug: h.slug }] : [];
    });
  }
  const pages = records.flatMap((row) => {
    const path = pathFor(row.kind, row.body.seo?.routeSlug ?? row.slug);
    return path &&
      (!['category', 'gallery'].includes(row.kind) ||
        row.body.presentation?.standalone)
      ? [{ ...row, path }]
      : [];
  });
  const paths = new Set(pages.map((r) => r.path));
  const history = release?.history ?? [];
  const ids = new Set(records.map((r) => r.contentId));
  const issues = await db.client.withSession(async (session) => {
    const invalid = new Set<string>();
    async function check(items: typeof pages): Promise<void> {
      if (!items.length) return;
      const result = await resolveMedia(
        db,
        items.flatMap((r) => mediaOf(r.body)),
        session,
        true,
      );
      if (!result.unavailable) return;
      if (items.length === 1) {
        invalid.add(items[0].contentId);
        return;
      }
      const half = Math.floor(items.length / 2);
      await check(items.slice(0, half));
      await check(items.slice(half));
    }
    await check(pages);
    return invalid;
  });
  const counts = (values: string[]) => {
    const map = new Map<string, number>();
    for (const value of values) map.set(value, (map.get(value) ?? 0) + 1);
    return (value: string) => (map.get(value) ?? 0) > 1;
  };
  const normalize = (s?: string) => s?.trim().toLowerCase() ?? '';
  const titles = counts(pages.map((r) => normalize(r.body.seo?.title)));
  const descriptions = counts(
    pages.map((r) => normalize(r.body.seo?.description)),
  );
  const repeated = counts(pages.map((r) => r.path));
  const rows = pages.map(({ contentId: id, path, body, revision, kind }) => {
    const seo = body.seo;
    const blockers: string[] = [];
    const suggestions: string[] = [];
    if (!seo?.title || !seo.description) blockers.push('Missing metadata');
    if (seo && titles(normalize(seo.title)))
      suggestions.push('Duplicate title');
    if (seo && descriptions(normalize(seo.description)))
      suggestions.push('Duplicate description');
    if (issues.has(id)) blockers.push('Unavailable image');
    if (
      mediaOf(body).some(
        (m) => !('decorative' in m && m.decorative) && !m.alt.trim(),
      )
    )
      suggestions.push('Missing alternative text');
    if (
      linksOf(body).some((link) => !knownLink(link, paths)) ||
      body.sections.some(
        (s) => s.visible && s.contentIds?.some((ref) => !ids.has(ref)),
      )
    )
      blockers.push('Broken link or selection');
    if (repeated(path) || history.some((h) => h.from === path))
      blockers.push('URL conflict');
    return {
      id,
      revision,
      kind,
      path,
      title: seo?.title ?? body.title,
      description: seo?.description,
      blockers,
      suggestions,
      indexable: !seo?.noindex,
    };
  });
  const filtered = rows.filter((r) =>
    [r.title, r.path, ...r.suggestions, ...r.blockers]
      .join(' ')
      .toLowerCase()
      .includes(search),
  );
  const totals: Record<string, number> = {};
  for (const row of rows)
    for (const reason of [...row.blockers, ...row.suggestions])
      totals[reason] = (totals[reason] ?? 0) + 1;
  return {
    total: rows.length,
    matched: filtered.length,
    eligible: rows.filter((r) => r.indexable && !r.blockers.length).length,
    blocked: rows.filter((r) => r.blockers.length).length,
    totals,
    items: filtered.slice(offset, offset + 10),
    history: history.slice(offset, offset + 10),
    historyCount: history.length,
  };
}
