import { z } from 'zod';
import type { Db } from 'mongodb';
import { startupIndex } from '../../database/startupDatabase.js';

export const mediaId = z.uuid();
export const formats = z.enum(['webp', 'avif']);
export const slots = z.enum([
  'original',
  'desktop-hero',
  'tablet-hero',
  'mobile-hero',
  'portfolio',
  'story',
  'service',
  'founder',
  'social',
]);
const unit = z.number().finite().min(0).max(1);
export const composition = z
  .strictObject({
    x: unit,
    y: unit,
    width: unit.min(0.05),
    height: unit.min(0.05),
    focusX: unit,
    focusY: unit,
    rotation: z.union([
      z.literal(0),
      z.literal(90),
      z.literal(180),
      z.literal(270),
    ]),
    slot: slots,
  })
  .refine(
    ({ x, y, width, height }) =>
      x + width <= 1.00000001 && y + height <= 1.00000001,
    'Crop must stay inside the image.',
  );
export type Composition = z.infer<typeof composition>;
export const full: Composition = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  focusX: 0.5,
  focusY: 0.5,
  rotation: 0,
  slot: 'original',
};
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^<>]*$/);
export const description = z.strictObject({
  title: text(120).min(1),
  alt: text(220),
  caption: text(300),
  credit: text(120),
  decorative: z.boolean(),
});
export type Description = z.infer<typeof description>;
export const collectionInput = z.strictObject({
  title: text(100).min(1),
  description: text(300),
  cover: mediaId.nullable(),
  order: z.number().int().min(0).max(10000),
  archived: z.boolean(),
});
export type Album = z.infer<typeof collectionInput> & {
  _id: string;
  revision: number;
};
export const expected = z.number().int().positive();
export interface Photograph extends Description {
  _id: string;
  revision: number;
  current: string;
  filename: string;
  createdAt: Date;
  updatedAt: Date;
  status: 'active' | 'archived' | 'withdrawn';
  collections: string[];
}
export interface Variant {
  format: z.infer<typeof formats>;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
}
export interface Version {
  _id: string;
  mediaId: string;
  original: string;
  mime: string;
  inputWidth: number;
  inputHeight: number;
  originalBytes: number;
  composition: Composition;
  variants: Variant[];
  createdAt: Date;
  uploadedBy: string;
  public?: boolean;
  label: 'upload' | 'crop';
  preview: Variant;
}
export const mediaStore = (db: Db) => ({
  photos: db.collection<Photograph>('editorialPhotos'),
  versions: db.collection<Version>('editorialPhotoVersions'),
  albums: db.collection<Album>('editorialPhotoCollections'),
  bytes: db.collection<{ _id: string; data: Buffer }>('editorialPhotoBytes'),
  originals: db.collection<{ _id: string; pieces: number; version: string }>(
    'editorialPhotoOriginals',
  ),
});
export async function indexEditorialMedia(db: Db) {
  const c = mediaStore(db);
  await startupIndex(c.photos, { createdAt: -1, _id: -1 });
  await startupIndex(c.photos, { status: 1, createdAt: -1, _id: -1 });
  await startupIndex(c.photos, { collections: 1, createdAt: -1, _id: -1 });
  await startupIndex(c.versions, { mediaId: 1, createdAt: -1, _id: -1 });
}
