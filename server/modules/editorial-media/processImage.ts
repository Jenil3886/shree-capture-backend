import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { full, type Composition, type Variant } from './model.js';

function bounded(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}
export const maxBytes =
  bounded('EDITORIAL_MEDIA_MAX_MIB', 24, 1, 32) * 1024 * 1024;
export const maxPixels =
  bounded('EDITORIAL_MEDIA_MAX_MEGAPIXELS', 48, 1, 60) * 1_000_000;
export const checksum = (data: Buffer) =>
  createHash('sha256').update(data).digest('hex');
const decoder = (data: Buffer) =>
  sharp(data, { failOn: 'warning', limitInputPixels: maxPixels });

export async function inspectImage(data: Buffer, declared: string) {
  if (!data.length || data.length > maxBytes)
    throw Error('Image exceeds the upload limit.');
  const meta = await decoder(data).metadata();
  const detected =
    meta.format === 'heif' && meta.compression === 'av1'
      ? 'image/avif'
      : meta.format === 'jpeg'
        ? 'image/jpeg'
        : meta.format === 'png'
          ? 'image/png'
          : meta.format === 'webp'
            ? 'image/webp'
            : '';
  if (
    !detected ||
    detected !== declared ||
    !meta.width ||
    !meta.height ||
    (meta.pages ?? 1) !== 1 ||
    meta.width * meta.height > maxPixels ||
    Math.max(meta.width, meta.height) > 20000
  )
    throw Error('Choose a valid single-image JPEG, PNG, WebP or AVIF.');
  return {
    mime: detected,
    inputWidth: meta.autoOrient.width,
    inputHeight: meta.autoOrient.height,
  };
}

export async function renderImage(
  data: Buffer,
  source: { inputWidth: number; inputHeight: number },
  crop: Composition = full,
) {
  const turned = crop.rotation === 90 || crop.rotation === 270;
  const width = turned ? source.inputHeight : source.inputWidth;
  const height = turned ? source.inputWidth : source.inputHeight;
  const left = Math.floor(crop.x * width),
    top = Math.floor(crop.y * height);
  const rect = {
    left,
    top,
    width: Math.min(width - left, Math.max(1, Math.round(crop.width * width))),
    height: Math.min(
      height - top,
      Math.max(1, Math.round(crop.height * height)),
    ),
  };
  // Resolve orientation before extracting in the final rotated coordinate space.
  const oriented = await decoder(data)
    .autoOrient()
    .rotate(crop.rotation)
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = {
    width: oriented.info.width,
    height: oriented.info.height,
    channels: oriented.info.channels,
  };
  const resize = (size: number) =>
    sharp(oriented.data, { raw })
      .extract(rect)
      .resize({
        width: size,
        height: 2560,
        fit: 'inside',
        withoutEnlargement: true,
      });
  async function rendition(format: 'webp' | 'avif', size: number) {
    const encoder = resize(size);
    const result = await (
      format === 'webp'
        ? encoder.webp({ quality: 88, effort: 3 })
        : encoder.avif({ quality: 61, effort: 3 })
    ).toBuffer({ resolveWithObject: true });
    const info: Variant = {
      format,
      width: result.info.width,
      height: result.info.height,
      bytes: result.data.length,
      checksum: checksum(result.data),
    };
    return { info, data: result.data };
  }
  const webpSizes =
    crop.slot === 'social'
      ? [480, 1200]
      : [240, 480, 720, 840, 1080, 1440, 1920];
  const avifSizes = crop.slot === 'social' ? [1200] : [480, 840, 1440, 1920];
  const outputs = [];
  const widths = new Set<string>();
  for (const [format, sizes] of [
    ['webp', webpSizes],
    ['avif', avifSizes],
  ] as const)
    for (const size of new Set(
      sizes.map((size) => Math.min(size, rect.width)),
    )) {
      const output = await rendition(format, size);
      const key = format + ':' + output.info.width;
      if (!widths.has(key)) {
        widths.add(key);
        outputs.push(output);
      }
    }
  const preview = await rendition('webp', 1280);
  // The editor preview uses the entire source even when the version has a crop.
  const originalPreview =
    crop === full
      ? preview
      : await decoder(data)
          .autoOrient()
          .resize({
            width: 1280,
            height: 1440,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .toColourspace('srgb')
          .webp({ quality: 85 })
          .toBuffer({ resolveWithObject: true })
          .then(({ data, info }) => ({
            data,
            info: {
              format: 'webp' as const,
              width: info.width,
              height: info.height,
              bytes: data.length,
              checksum: checksum(data),
            },
          }));
  return { outputs, preview: originalPreview };
}
