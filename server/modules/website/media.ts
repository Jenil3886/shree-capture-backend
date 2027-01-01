import { resolveEditorial } from '../editorial-media/releaseAssets.js';
import type { ClientSession, Db } from 'mongodb';
import { initialPhotos } from '../../database/seed/seedData.js';
import type { MediaReference } from './content.js';
import type { PublicAsset } from './storage.js';

const placements = new Map<string, string>(
  initialPhotos
    .filter(({ src }) =>
      /^\/images\/[a-z0-9/_-]+\.(?:jpg|jpeg|png|webp|avif)$/i.test(src),
    )
    .map(({ id, src }) => [id, src]),
);
export const mediaKey = ({
  source,
  id,
}: Pick<MediaReference, 'source' | 'id'>) => source + ':' + id;

export async function resolveMedia(
  db: Db,
  refs: MediaReference[],
  session: ClientSession,
  allowArchived = false,
) {
  const unique = new Map(refs.map((ref) => [mediaKey(ref), ref]));
  const brandingIds = [...unique.values()]
    .filter(({ source }) => source === 'branding')
    .map(({ id }) => id);
  const publicIds = new Set(
    brandingIds.length
      ? (
          await db
            .collection<{ _id: string }>('brandingAssets')
            .find(
              {
                _id: { $in: brandingIds },
                lifecycle: 'retained',
                public: true,
              },
              { session, projection: { _id: 1 } },
            )
            .toArray()
        ).map(({ _id }) => _id)
      : [],
  );
  const editorial = await resolveEditorial(
    db,
    [...unique.values()]
      .filter(({ source }) => source === 'editorial')
      .map(({ id }) => id),
    session,
    allowArchived,
  );
  const assets = new Map<string, PublicAsset>();
  for (const [key, { source, id }] of unique) {
    if (source === 'editorial') {
      const item = editorial.get(id);
      if (!item) return { unavailable: { source, id } } as const;
      assets.set(key, item);
      continue;
    }
    const url =
      source === 'placement'
        ? placements.get(id)
        : publicIds.has(id)
          ? '/api/branding/assets/' + id
          : undefined;
    if (!url) return { unavailable: { source, id } } as const;
    assets.set(key, { source, id, url });
  }
  return { assets } as const;
}
