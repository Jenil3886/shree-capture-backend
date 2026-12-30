import sharp from 'sharp';
import { WorkspaceError } from '../workspace/workspaceCommands.js';

export async function thumbnail(value: string) {
  if (!value) return '';
  try {
    const match =
      /^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match || value.includes('\n')) throw Error();
    const img = sharp(Buffer.from(match[2], 'base64'), {
      limitInputPixels: 4000000,
    });
    const meta = await img.metadata();
    if (
      meta.format !== match[1] ||
      !meta.width ||
      !meta.height ||
      meta.width > 4096 ||
      meta.height > 4096 ||
      (meta.pages ?? 1) > 1
    )
      throw Error();
    const bytes = await img
      .rotate()
      .resize(144, 144)
      .webp({ quality: 82 })
      .toBuffer();
    return 'data:image/webp;base64,' + bytes.toString('base64');
  } catch {
    throw new WorkspaceError(422, 'Choose a valid JPEG, PNG or WebP photo.');
  }
}
