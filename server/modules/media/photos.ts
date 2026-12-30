import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import multer from 'multer';
import { MongoServerError, type ClientSession } from 'mongodb';
import sharp from 'sharp';
import {
  cropPositions,
  maxPhotoBytes,
  type CropPosition,
} from './photoContract.js';
import { initialPhotos } from '../../database/seed/seedData.js';
import {
  publicPhoto,
  type PhotoDocument,
  type StudioCollections,
} from '../../database/database.js';
import { errorDetails, serviceLog } from '../../infrastructure/logging/serviceLog.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';
import type { PhotoStorage } from '../../infrastructure/storage/cloudinary.js';

const catalogue = new Map(initialPhotos.map((photo) => [photo.id, photo]));

const acceptedFormats = ['jpeg', 'png', 'webp'];
const multipart = multer({
  limits: {
    fileSize: maxPhotoBytes,
    files: 1,
    fields: 3,
    fieldSize: 2048,
    parts: 5,
  },
}).single('photo');

async function validatedImage(buffer: Buffer) {
  const decoder = sharp(buffer, {
    limitInputPixels: 40_000_000,
    failOn: 'warning',
  });
  const { format, pages } = await decoder.metadata();
  if (!format || !acceptedFormats.includes(format) || (pages ?? 1) > 1) {
    throw new Error('Unsupported image format');
  }
  return decoder
    .rotate()
    .resize({
      width: 3840,
      height: 3840,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 94 })
    .toBuffer();
}

export function photoRoutes(
  photos: StudioCollections['photos'],
  requireEditor: RequestHandler,
  storage?: PhotoStorage,
  observe?: (ok: boolean) => void,
  commit?: (
    res: Response,
    placement: string,
    save: (session?: ClientSession) => Promise<PhotoDocument | null>,
  ) => Promise<PhotoDocument | null>,
) {
  const router = Router();

  async function removeIfUnused(publicId: string, requestId?: string) {
    if (!storage) return;
    try {
      if (!(await photos.findOne({ publicId }, { projection: { _id: 1 } })))
        await storage.remove(publicId);
    } catch (error) {
      serviceLog('warn', 'photos.cleanup.failure', {
        requestId,
        ...errorDetails(error),
      });
    }
  }

  router.get('/', async (_req, res) => {
    const documents = await photos
      .find({ _id: { $in: [...catalogue.keys()] } })
      .toArray();
    const savedById = new Map(documents.map((photo) => [photo._id, photo]));
    res.set('Cache-Control', 'no-cache').json(
      initialPhotos.map((placement) => {
        const saved = savedById.get(placement.id);
        return saved ? publicPhoto(saved) : placement;
      }),
    );
  });

  router.use((req, res, next) => {
    if (req.method === 'PUT') res.set('Cache-Control', 'no-store');
    next();
  });

  let uploading = false;
  const reserveUpload: RequestHandler = (_req, res, next) => {
    if (uploading) {
      res.set('Retry-After', '2').status(503).json({
        message:
          'Another photo is being processed. Try this upload again shortly.',
      });
      return;
    }
    uploading = true;
    // The request can disconnect while Sharp or Cloudinary still owns memory.
    next();
  };
  const upload: RequestHandler = async (req, res) => {
    const id = req.params.id;
    const placement = typeof id === 'string' ? catalogue.get(id) : undefined;
    if (!placement) {
      res.status(404).json({ message: 'Photo placement not found.' });
      return;
    }
    if (!storage) {
      res.status(503).json({ message: 'Photo storage is not configured.' });
      return;
    }

    const { alt, crop, revision: revisionInput } = req.body ?? {};
    if (
      !req.file ||
      typeof alt !== 'string' ||
      alt.length > 500 ||
      !cropPositions.includes(crop as CropPosition) ||
      typeof revisionInput !== 'string' ||
      !/^(0|[1-9]\d*)$/.test(revisionInput) ||
      !Number.isSafeInteger(Number(revisionInput))
    ) {
      res.status(400).json({
        message:
          'Provide an image, valid crop and up to 500 characters of alt text.',
      });
      return;
    }
    const revision = Number(revisionInput);
    const previous = await photos.findOne({ _id: placement.id });
    const conflict = {
      message:
        'This photo was changed by another editor. Refresh the page before trying again.',
    };
    if ((previous?.revision ?? placement.revision) !== revision) {
      res.status(409).json(conflict);
      return;
    }

    let bytes: Buffer;
    try {
      bytes = await validatedImage(req.file.buffer);
    } catch {
      res.status(400).json({
        message:
          'Choose a valid JPEG, PNG, or WebP image (up to 8 MB and 40 megapixels).',
      });
      return;
    }

    const publicId = `shree-mukundam/${randomUUID()}`;
    let asset;
    try {
      asset = await storage.upload(bytes, publicId);
      observe?.(true);
    } catch (error) {
      observe?.(false);
      // A timed-out upload may still complete. Keep its unique ID for reconciliation.
      serviceLog('warn', 'photos.upload.failure', {
        requestId: res.locals.requestId,
        ...errorDetails(error),
      });
      res.status(502).json({
        message:
          'The photo could not be uploaded. Your current photo is unchanged.',
      });
      return;
    }

    let saved;
    try {
      const replacement = { ...asset, publicId, alt: alt.trim(), crop };
      const persist = async (session?: ClientSession) => {
        if (previous) {
          // Only the request that owns this revision can replace an existing record.
          return photos.findOneAndUpdate(
            { _id: placement.id, revision },
            { $set: replacement, $inc: { revision: 1 } },
            { returnDocument: 'after', session },
          );
        }
        // The first replacement claims the stable placement ID.
        const first = {
          _id: placement.id,
          ...replacement,
          revision: revision + 1,
        };
        await photos.insertOne(first, { session });
        return first;
      };
      saved = commit
        ? await commit(res, placement.id, persist)
        : await persist();
    } catch (error) {
      if (error instanceof WorkspaceError) {
        await removeIfUnused(publicId, res.locals.requestId);
        res.status(error.status).json({ message: error.message });
        return;
      }

      if (
        !previous &&
        error instanceof MongoServerError &&
        error.code === 11000
      ) {
        await removeIfUnused(publicId, res.locals.requestId);
        res.status(409).json(conflict);
        return;
      }
      if (error instanceof MongoServerError && error.code === 121) {
        await removeIfUnused(publicId, res.locals.requestId);
        res.status(503).json({
          message:
            'The photo update was rejected. Your current photo is unchanged.',
        });
        return;
      }

      // A database timeout may have followed a successful write. Never delete an asset with an uncertain outcome.
      saved = await photos
        .findOne({ _id: placement.id, publicId })
        .catch(() => null);
      if (!saved) {
        serviceLog('warn', 'photos.save.unconfirmed', {
          requestId: res.locals.requestId,
          ...errorDetails(error),
        });
        res.status(503).json({
          message:
            'The save could not be confirmed. Reload the page before trying again.',
        });
        return;
      }
    }
    if (!saved) {
      await removeIfUnused(publicId, res.locals.requestId);
      res.status(409).json(conflict);
      return;
    }

    res.json(publicPhoto(saved));
    if (previous?.publicId)
      void removeIfUnused(previous.publicId, res.locals.requestId);
  };

  router.put('/:id', requireEditor, reserveUpload, (req, res, next) => {
    multipart(req, res, (error: unknown) => {
      if (error) {
        uploading = false;
        next(error);
        return;
      }
      void Promise.resolve(upload(req, res, next))
        .finally(() => {
          uploading = false;
        })
        .catch(next);
    });
  });

  return router;
}
