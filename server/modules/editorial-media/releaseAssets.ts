import type { PublicAsset } from '../website/storage.js';
import type { ClientSession, Db } from 'mongodb';
import { mediaStore } from './model.js';

export function editorialUrl(id: string, format: string, width: number) {
  return '/api/editorial-media/' + id + '/' + format + '/' + width;
}
export async function resolveEditorial(
  db: Db,
  ids: string[],
  session: ClientSession,
  allowArchived = false,
) {
  if (!ids.length) return new Map<string, PublicAsset>();
  const c = mediaStore(db);
  const versions = await c.versions
    .find(
      { _id: { $in: ids } },
      { session, projection: { uploadedBy: 0, original: 0 } },
    )
    .toArray();
  const heads = await c.photos
    .find(
      {
        _id: { $in: [...new Set(versions.map(({ mediaId }) => mediaId))] },
        status: allowArchived ? { $ne: 'withdrawn' } : 'active',
      },
      { session, projection: { _id: 1 } },
    )
    .toArray();
  const available = new Set(heads.map(({ _id }) => _id));
  const result = new Map<string, PublicAsset>();
  for (const { _id, mediaId, variants, composition } of versions) {
    if (!available.has(mediaId)) continue;
    const fallback = variants.filter(({ format }) => format === 'webp').at(-1);
    if (!fallback) continue;
    result.set(_id, {
      source: 'editorial',
      composition,
      id: _id,
      url: editorialUrl(_id, fallback.format, fallback.width),
      variants: variants.map(({ format, width, height, bytes, checksum }) => ({
        format,
        width,
        height,
        bytes,
        checksum,
        url: editorialUrl(_id, format, width),
      })),
    });
  }
  return result;
}
