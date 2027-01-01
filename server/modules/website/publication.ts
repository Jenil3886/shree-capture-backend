import { createHash } from 'node:crypto';
import {
  knownLink,
  linksOf,
  mediaOf,
  publicBody,
  publishable,
} from './content.js';
import { mediaKey } from './media.js';
import type { ReleaseEntry } from './storage.js';

export class WebsiteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: object,
  ) {
    super(message);
  }
}
export const digest = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(value) ?? 'null')
    .digest('hex');

export function presentEntry(row: ReleaseEntry) {
  return {
    id: row.contentId,
    revision: row.revision,
    kind: row.kind,
    slug: row.slug,
    path: row.path,
    body: publicBody(row.body),
    assets: row.assets.map(({ source, id, url, variants, composition }) => ({
      source,
      id,
      url,
      ...(variants && { variants }),
      ...(composition && { composition }),
    })),
  };
}
export function releaseManifest(entries: ReleaseEntry[]) {
  return entries.map(presentEntry).sort((a, b) => a.id.localeCompare(b.id));
}
export function validateRelease(entries: ReleaseEntry[]) {
  const records = new Map(entries.map((row) => [row.contentId, row]));
  const routes = new Set(entries.flatMap(({ path }) => (path ? [path] : [])));
  if (routes.size !== entries.filter(({ path }) => path !== null).length)
    throw new WebsiteError(
      422,
      'DUPLICATE_ROUTE',
      'Two revisions claim the same route.',
    );
  for (const row of entries) {
    if (!publishable(row.kind, row.body))
      throw new WebsiteError(
        422,
        'INCOMPLETE_CONTENT',
        'Complete visible sections and required metadata.',
        { contentId: row.contentId },
      );
    for (const section of row.body.sections.filter(({ visible }) => visible)) {
      const expected =
        section.key === 'services'
          ? ['service']
          : section.key === 'related' && row.kind === 'service'
            ? ['service', 'story']
            : section.key === 'collections'
              ? ['category']
              : section.key === 'galleries'
                ? ['gallery']
                : ['featured', 'moments', 'related', 'stories'].includes(
                      section.key,
                    )
                  ? ['story']
                  : [];
      if (
        section.contentIds?.some((id) => {
          const target = records.get(id);
          return (
            !target ||
            id === row.contentId ||
            !expected.includes(target.kind) ||
            target.body.layoutVersion !== 1
          );
        })
      )
        throw new WebsiteError(
          422,
          'UNRESOLVED_CONTENT',
          'Choose published content of the appropriate type.',
          { contentId: row.contentId },
        );
    }
    const missing = linksOf(row.body).find((to) => !knownLink(to, routes));
    if (missing)
      throw new WebsiteError(
        422,
        'UNRESOLVED_LINK',
        'A linked route is absent from the release.',
        { contentId: row.contentId, route: missing },
      );
    const references = mediaOf(row.body);
    if (
      references.some(
        (ref) =>
          ref.source === 'editorial' && !ref.decorative && !ref.alt.trim(),
      )
    )
      throw new WebsiteError(
        422,
        'MISSING_MEDIA_ALT',
        'Describe each editorial photograph or mark it as decorative before publication.',
        { contentId: row.contentId },
      );
    const media = new Set(row.assets.map(mediaKey));
    if (references.some((ref) => !media.has(mediaKey(ref))))
      throw new WebsiteError(
        422,
        'UNRESOLVED_MEDIA',
        'A public asset is unavailable.',
        { contentId: row.contentId },
      );
  }
}

export interface PublicationVerifier {
  verify(
    entries: ReleaseEntry[],
    expectedChecksum: string,
    artifactChecksum: string,
  ): Promise<boolean>;
}
const html = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

// The local artifact is a deterministic build handoff, including crawlable
// headings and text. The hosted website still uses its own prerenderer.
export function localArtifact(entries: ReleaseEntry[]) {
  const manifest = releaseManifest(entries);
  return {
    checksum: digest(manifest),
    routes: manifest
      .filter(({ path }) => path !== null)
      .map(({ path, body }) => ({
        path,
        html:
          '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>' +
          html(body.seo?.title ?? body.title) +
          '</title><main><h1>' +
          html(body.heading ?? body.title) +
          '</h1>' +
          (body.description ? '<p>' + html(body.description) + '</p>' : '') +
          body.sections
            .map(
              (section) =>
                ('heading' in section && section.heading
                  ? '<h2>' + html(section.heading) + '</h2>'
                  : '') +
                ('paragraphs' in section
                  ? section.paragraphs
                      .map((paragraph) => '<p>' + html(paragraph) + '</p>')
                      .join('')
                  : ''),
            )
            .join('') +
          '</main>',
      })),
  };
}
export const localPublication: PublicationVerifier = {
  async verify(entries, expectedChecksum, artifactChecksum) {
    validateRelease(entries);
    const artifact = localArtifact(entries);
    return (
      artifact.checksum === expectedChecksum &&
      digest(artifact) === artifactChecksum
    );
  },
};
