// Photo preparation in the renderer: perspective flattening from the sheet corners, rotation,
// greyscale + contrast stretch, downscaling, and handwriting crops for the reading pass.
import type { Img } from '@core/api';

export type Quad = { tl: P; tr: P; br: P; bl: P };
type P = { x: number; y: number };

export async function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('This image could not be opened. It may be damaged, or in a format other than JPEG, PNG or HEIC.'));
    im.src = dataUrl;
  });
}

/** Solve the 3x3 homography mapping 4 src points to 4 dst points. */
function homography(src: P[], dst: P[]): number[] {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i],
      { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  // gaussian elimination
  const n = 8;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    [b[c], b[piv]] = [b[piv], b[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const h = b.map((v, i) => v / A[i][i]);
  return [...h, 1];
}

export interface Prepared {
  dataUrl: string;
  width: number;
  height: number;
}

/** Flatten the quad to a rectangle, rotate clockwise by `rot`, boost contrast, fit within maxSide. */
export async function prepareImage(dataUrl: string, quad: Quad | null, rot: 0 | 90 | 180 | 270, maxSide = 2000, enhance = true): Promise<Prepared> {
  const im = await loadImage(dataUrl);
  const W0 = im.naturalWidth,
    H0 = im.naturalHeight;
  const q = quad ?? { tl: { x: 0, y: 0 }, tr: { x: W0, y: 0 }, br: { x: W0, y: H0 }, bl: { x: 0, y: H0 } };
  const d = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
  let w = (d(q.tl, q.tr) + d(q.bl, q.br)) / 2;
  let h = (d(q.tl, q.bl) + d(q.tr, q.br)) / 2;
  const s = Math.min(1, maxSide / Math.max(w, h));
  w = Math.round(w * s);
  h = Math.round(h * s);

  const srcC = document.createElement('canvas');
  srcC.width = W0;
  srcC.height = H0;
  const sctx = srcC.getContext('2d', { willReadFrequently: true })!;
  sctx.drawImage(im, 0, 0);
  const src = sctx.getImageData(0, 0, W0, H0).data;

  // dst (rectangle) -> src (quad)
  const H = homography(
    [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ],
    [q.tl, q.tr, q.br, q.bl]
  );
  const out = new ImageData(w, h);
  const o = out.data;
  const lum = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const X = x + 0.5,
        Y = y + 0.5;
      const den = H[6] * X + H[7] * Y + 1;
      const sx = (H[0] * X + H[1] * Y + H[2]) / den - 0.5;
      const sy = (H[3] * X + H[4] * Y + H[5]) / den - 0.5;
      const x0 = Math.max(0, Math.min(W0 - 2, Math.floor(sx))),
        y0 = Math.max(0, Math.min(H0 - 2, Math.floor(sy)));
      const fx = Math.min(1, Math.max(0, sx - x0)),
        fy = Math.min(1, Math.max(0, sy - y0));
      const i00 = (y0 * W0 + x0) * 4,
        i10 = i00 + 4,
        i01 = i00 + W0 * 4,
        i11 = i01 + 4;
      const k = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const v = src[i00 + c] * (1 - fx) * (1 - fy) + src[i10 + c] * fx * (1 - fy) + src[i01 + c] * (1 - fx) * fy + src[i11 + c] * fx * fy;
        o[k + c] = v;
      }
      o[k + 3] = 255;
      // blue channel carries pencil best on yellow tracing paper; mix for a robust grey
      lum[y * w + x] = 0.25 * o[k] + 0.35 * o[k + 1] + 0.4 * o[k + 2];
    }
  if (enhance) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < lum.length; i++) hist[Math.max(0, Math.min(255, lum[i] | 0))]++;
    const pct = (p: number) => {
      let acc = 0;
      for (let i = 0; i < 256; i++) {
        acc += hist[i];
        if (acc >= p * lum.length) return i;
      }
      return 255;
    };
    const lo = pct(0.01),
      hi = Math.max(lo + 10, pct(0.6)); // paper is the bulk of the pixels: push it to white
    for (let i = 0; i < lum.length; i++) {
      let v = ((lum[i] - lo) / (hi - lo)) * 255;
      v = 255 * Math.pow(Math.max(0, Math.min(1, v / 255)), 1.6);
      o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = v;
    }
  }
  const c1 = document.createElement('canvas');
  c1.width = w;
  c1.height = h;
  c1.getContext('2d')!.putImageData(out, 0, 0);
  const c2 = document.createElement('canvas');
  const swap = rot === 90 || rot === 270;
  c2.width = swap ? h : w;
  c2.height = swap ? w : h;
  const ctx = c2.getContext('2d')!;
  ctx.translate(c2.width / 2, c2.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(c1, -w / 2, -h / 2);
  return { dataUrl: c2.toDataURL('image/jpeg', 0.9), width: c2.width, height: c2.height };
}

/** Downscale any image for a quick AI pass (triage). */
export async function thumbnail(dataUrl: string, maxSide = 1400): Promise<{ img: Img; width: number; height: number }> {
  const im = await loadImage(dataUrl);
  const s = Math.min(1, maxSide / Math.max(im.naturalWidth, im.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(im.naturalWidth * s);
  c.height = Math.round(im.naturalHeight * s);
  c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height);
  return { img: toImg(c.toDataURL('image/jpeg', 0.88)), width: im.naturalWidth, height: im.naturalHeight };
}

export function toImg(dataUrl: string): Img {
  const m = /^data:(image\/(?:png|jpeg));base64,(.*)$/.exec(dataUrl);
  if (!m) throw new Error('Unsupported image data');
  return { mediaType: m[1] as Img['mediaType'], base64: m[2] };
}

/** Crop a box (pixels of the prepared image), padded, upscaled so small handwriting is legible. */
export async function crop(im: HTMLImageElement, box: { x: number; y: number; w: number; h: number }, pad = 0.6): Promise<string> {
  const px = Math.max(24, box.w * pad),
    py = Math.max(24, box.h * pad);
  const x = Math.max(0, box.x - px),
    y = Math.max(0, box.y - py);
  const w = Math.min(im.naturalWidth - x, box.w + 2 * px),
    h = Math.min(im.naturalHeight - y, box.h + 2 * py);
  const s = Math.min(4, Math.max(1, 220 / Math.max(1, Math.min(w, h))));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(im, x, y, w, h, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

/** Make an imported photo safe to work with: decodable, not absurdly large, at least readable size. */
export async function normalizePhoto(dataUrl: string): Promise<{ dataUrl: string; width: number; height: number }> {
  const im = await loadImage(dataUrl);
  const W = im.naturalWidth,
    H = im.naturalHeight;
  if (!W || !H) throw new Error('This image appears to be empty or damaged.');
  if (Math.max(W, H) < 500) throw new Error(`This image is only ${W}×${H} pixels — too small to read handwriting. Use the original photo from the phone.`);
  const MAX = 4000;
  if (Math.max(W, H) <= MAX) return { dataUrl, width: W, height: H };
  const s = MAX / Math.max(W, H);
  const c = document.createElement('canvas');
  c.width = Math.round(W * s);
  c.height = Math.round(H * s);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Not enough memory to open this photo. Close other programs and try again.');
  ctx.drawImage(im, 0, 0, c.width, c.height);
  return { dataUrl: c.toDataURL('image/jpeg', 0.9), width: c.width, height: c.height };
}
