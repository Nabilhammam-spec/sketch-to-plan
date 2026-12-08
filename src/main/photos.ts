// Imported photo bytes -> data URL the window can show. iPhone HEIC photos are converted to JPEG
// (Chromium cannot decode HEIC). No Electron imports, so it can be unit-tested.
import { extname } from 'node:path';
import heicConvert from 'heic-convert';

export const isHeic = (buf: Buffer, name: string) => /\.(heic|heif)$/i.test(name) || /^ftyp(heic|heix|hevc|hevx|mif1|msf1)$/.test(buf.subarray(4, 12).toString('latin1'));
const MIME: Record<string, string> = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.bmp': 'image/bmp' };

/** Photo bytes -> a data URL the window can display; iPhone HEIC photos are converted to JPEG. */
export async function photoToDataUrl(buf: Buffer, name: string, warn: (msg: string) => void = () => {}): Promise<string> {
  if (!buf.length) throw new Error('The file is empty.');
  if (isHeic(buf, name)) {
    try {
      const jpg = await heicConvert({ buffer: new Uint8Array(buf), format: 'JPEG', quality: 0.9 });
      return `data:image/jpeg;base64,${Buffer.from(jpg).toString('base64')}`;
    } catch (e) {
      warn(`HEIC conversion failed for ${name}: ${e instanceof Error ? e.message : String(e)}`);
      throw new Error('This iPhone photo (HEIC) could not be converted. Export it as JPEG (or set the iPhone camera to "Most Compatible") and import again.');
    }
  }
  const mime = MIME[extname(name).toLowerCase()];
  if (!mime) throw new Error('This file type is not supported. Use a JPEG, PNG or HEIC photo.');
  return `data:${mime};base64,${buf.toString('base64')}`;
}
