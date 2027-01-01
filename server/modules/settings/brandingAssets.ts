import { hasPermission } from '../iam/permissions.js';
import { createHash, randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { ClientSession, Db } from 'mongodb';
import multer from 'multer';
import sharp from 'sharp';
import type { BusinessProfile } from './businessProfile.js';

const maxBytes = 4 * 1024 * 1024;
const pixels = 16_000_000;
const types: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
export const brandingPath = /^\/api\/branding\/assets\/([0-9a-f-]{36})$/;
const publicSlots = [
  'logo',
  'alternateLogo',
  'favicon',
  'icon',
  'socialImage',
] as const;
type Asset = {
  _id: string;
  filename: string;
  creator: string;
  createdAt: Date;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
  contentType: string;
  original: Buffer;
  delivery: Buffer;
  lifecycle: 'draft' | 'retained';
  public?: boolean;
};
const assets = (db: Db) => db.collection<Asset>('brandingAssets');
const metadata = { original: 0, delivery: 0, creator: 0 };
const ownerOnly: RequestHandler = (_req, res, next) => {
  if (res.locals.workspaceActor?.role !== 'owner') {
    res.status(403).json({ message: 'Studio Owner access required.' });
    return;
  }
  next();
};

export async function normalizeBrandingImage(
  original: Buffer,
  declared: string,
) {
  if (!original.length || original.length > maxBytes)
    throw Error('Choose an image up to 4 MiB.');
  const image = sharp(original, {
    limitInputPixels: pixels,
    failOn: 'warning',
  });
  const meta = await image.metadata();
  if (
    !meta.format ||
    types[meta.format] !== declared ||
    !meta.width ||
    !meta.height ||
    (meta.pages ?? 1) > 1
  )
    throw Error('Choose a valid single-frame PNG, JPEG or WebP.');
  const { data, info } = await image
    .rotate()
    .resize(1600, 1600, {
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ lossless: meta.format !== 'jpeg', quality: 92 })
    .toBuffer({ resolveWithObject: true });
  if (data.length > maxBytes) throw Error('Choose a smaller image.');
  return {
    delivery: data,
    width: info.width,
    height: info.height,
    bytes: original.length,
    checksum: createHash('sha256').update(original).digest('hex'),
    contentType: declared,
  };
}

function deliveryBytes(value: Asset['delivery']) {
  // MongoDB represents the stored BSON binary as Binary unless buffers are promoted.
  return Buffer.isBuffer(value)
    ? value
    : Buffer.from((value as unknown as { buffer: Uint8Array }).buffer);
}

export async function brandingDataUrl(
  db: Db,
  path?: string,
  session?: ClientSession,
) {
  const id = brandingPath.exec(path ?? '')?.[1];
  if (!id) return;
  const asset = await assets(db).findOne(
    { _id: id, lifecycle: 'retained' },
    { session, projection: { delivery: 1 } },
  );
  return (
    (asset &&
      'data:image/webp;base64,' +
        deliveryBytes(asset.delivery).toString('base64')) ||
    undefined
  );
}

export async function retainBranding(
  db: Db,
  branding: BusinessProfile['branding'],
  session: ClientSession,
) {
  for (const [slot, path] of Object.entries(branding ?? {})) {
    if (typeof path !== 'string') continue;
    const id = brandingPath.exec(path)?.[1];
    if (!id) continue;
    const publish = publicSlots.some((name) => name === slot);
    const result = await assets(db).updateOne(
      { _id: id },
      {
        $set: {
          lifecycle: 'retained',
          ...(publish && { public: true }),
        },
      },
      { session },
    );
    if (!result.matchedCount) return false;
  }
  return true;
}

export function brandingRoutes(
  db: Db,
  authenticate: RequestHandler,
  studioOrigin?: string,
) {
  const router = Router();
  const protectStudio: RequestHandler = (req, res, next) => {
    if (!studioOrigin || req.get('Origin') !== studioOrigin) {
      res.status(403).json({ message: 'Open Studio to change branding.' });
      return;
    }
    next();
  };
  const upload = multer({
    limits: { fileSize: maxBytes, files: 1, fields: 0, parts: 2 },
  }).single('image');
  router.get('/', authenticate, ownerOnly, async (_req, res) => {
    res
      .set('Cache-Control', 'private, no-store')
      .json(
        await assets(db)
          .find({}, { projection: metadata })
          .sort({ createdAt: -1, _id: -1 })
          .limit(100)
          .toArray(),
      );
  });
  router.post(
    '/',
    protectStudio,
    authenticate,
    ownerOnly,
    upload,
    async (req, res) => {
      if (!req.file) {
        res.status(400).json({ message: 'Choose an image to upload.' });
        return;
      }
      let normalized;
      try {
        normalized = await normalizeBrandingImage(
          req.file.buffer,
          req.file.mimetype,
        );
      } catch {
        res.status(422).json({
          message:
            'Choose a valid PNG, JPEG or WebP up to 4 MiB and 16 megapixels.',
        });
        return;
      }
      const { delivery, ...details } = normalized;
      const asset = {
        ...details,
        _id: randomUUID(),
        creator: String(res.locals.workspaceActor.accountId),
        createdAt: new Date(),
        filename: Array.from(req.file.originalname)
          .filter(
            (char) =>
              char >= ' ' &&
              char !== '/' &&
              char.charCodeAt(0) !== 92 &&
              char.charCodeAt(0) !== 127,
          )
          .join('')
          .slice(0, 120),
        lifecycle: 'draft' as const,
      };
      await assets(db).insertOne({
        ...asset,
        original: req.file.buffer,
        delivery,
      });
      const { _id, filename, lifecycle, createdAt } = asset;
      res
        .set('Cache-Control', 'no-store')
        .status(201)
        .json({ ...details, _id, filename, lifecycle, createdAt });
    },
  );
  router.post(
    '/:id/discard',
    protectStudio,
    authenticate,
    ownerOnly,
    async (req, res) => {
      const result = await assets(db).deleteOne({
        _id: req.params.id,
        lifecycle: 'draft',
      });
      res.status(result.deletedCount ? 204 : 409).end();
    },
  );
  router.get(
    '/assets/:id',
    async (req, res, next) => {
      const asset = await assets(db).findOne(
        { _id: req.params.id, public: true },
        { projection: { delivery: 1 } },
      );
      if (!asset) return next();
      res
        .type('webp')
        .set('Cache-Control', 'public, max-age=31536000, immutable')
        .send(deliveryBytes(asset.delivery));
    },
    authenticate,
    async (req, res) => {
      const actor = res.locals.workspaceActor;
      const owner = actor?.role === 'owner';
      if (!owner && !hasPermission(actor?.role, 'documents.read')) {
        res.sendStatus(403);
        return;
      }
      const asset = await assets(db).findOne(
        {
          _id: req.params.id,
          ...(!owner && { lifecycle: 'retained' }),
        },
        { projection: { delivery: 1 } },
      );
      if (!asset) {
        res.sendStatus(404);
        return;
      }
      res
        .type('webp')
        .set('Cache-Control', 'private, no-store')
        .send(deliveryBytes(asset.delivery));
    },
  );
  return router;
}
