import type { SavedPhoto } from './photoContract.js';
import { type PhotoDocument } from '../../database/database.js';

export function publicPhoto({ _id, ...photo }: PhotoDocument): SavedPhoto {
  const { src, publicId, width, height, alt, crop, revision, variants } = photo;
  return {
    id: _id,
    src,
    publicId,
    width,
    height,
    alt,
    crop,
    revision,
    variants: variants?.map(({ width, src }) => ({ width, src })),
  };
}
