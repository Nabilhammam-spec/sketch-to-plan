// Import pipeline: triage -> flatten/rotate -> recognise (x consistency runs) -> read handwriting -> build drawing.
import type { Project, Drawing, DrawingKind } from '@core/types';
import type { Triage, PlanRecognition, DetailRecognition } from '@core/ai/schemas';
import type { Result, AiOpts } from '@core/api';
import { buildPlanDrawing, buildDetailDrawing, type ReadingIn } from '@core/build';
import { normalizeDimText } from '@core/units';
import { floorsOf } from '@core/project';
import { api } from './api';
import { AiFailure, BLOCKING } from './errors';
import { prepareImage, thumbnail, toImg, loadImage, crop, type Quad, type Prepared } from './imageprep';

export type KindChoice = 'auto' | DrawingKind;

export interface ImportItem {
  id: string;
  name: string; // file name
  dataUrl: string; // original photo
  kind: KindChoice;
  title: string; // drawing name override
  hint: string;
  levelOrder: number | null;
  triage?: Triage;
  quad?: Quad | null;
  rotation?: 0 | 90 | 180 | 270;
  imgW?: number;
  imgH?: number;
  prepared?: Prepared;
  status: 'new' | 'triaging' | 'ready' | 'recognising' | 'done' | 'error';
  error?: string;
  stage?: string;
}

function unwrap<T>(r: Result<T>): T {
  if (!r.ok) throw new AiFailure(r.error, r.kind);
  return r.value;
}

const aiOpts = (p: Project): AiOpts => ({ model: p.settings.model, effort: p.settings.effort });

export async function triageItem(item: ImportItem, project: Project): Promise<ImportItem> {
  const th = await thumbnail(item.dataUrl, 1400);
  const t = unwrap(await api.triage(th.img, aiOpts(project)));
  const W = th.width,
    H = th.height;
  const P = (p: { x: number; y: number }) => ({ x: (p.x / 1000) * W, y: (p.y / 1000) * H });
  let quad: Quad | null = { tl: P(t.paperCorners.topLeft), tr: P(t.paperCorners.topRight), br: P(t.paperCorners.bottomRight), bl: P(t.paperCorners.bottomLeft) };
  // ignore implausible quads (tiny or nearly the whole image)
  const area = Math.abs((quad.tr.x - quad.tl.x) * (quad.bl.y - quad.tl.y));
  if (area < W * H * 0.15) quad = null;
  return { ...item, triage: t, quad, rotation: Number(t.rotationClockwise) as 0 | 90 | 180 | 270, imgW: W, imgH: H, kind: item.kind, title: item.title || t.title || '', status: 'ready' };
}

/** Kind actually used for an item. */
export function resolvedKind(item: ImportItem): DrawingKind {
  if (item.kind !== 'auto') return item.kind;
  const k = item.triage?.sketchKind;
  if (!k || k === 'other') return 'detail';
  return k;
}

export async function recognizeItem(item: ImportItem, project: Project, progress: (stage: string, frac: number) => void, signal: { cancelled: boolean }): Promise<Drawing> {
  const kind = resolvedKind(item);
  progress('Flattening photo', 0.05);
  // the quad is stored in thumbnail pixels (imgW x imgH); scale it to the original photo
  let quad = item.quad ?? null;
  if (quad && item.imgW && item.imgH) {
    const orig = await loadImage(item.dataUrl);
    const sx = orig.naturalWidth / item.imgW,
      sy = orig.naturalHeight / item.imgH;
    const S = (p: { x: number; y: number }) => ({ x: p.x * sx, y: p.y * sy });
    quad = { tl: S(quad.tl), tr: S(quad.tr), br: S(quad.br), bl: S(quad.bl) };
  }
  const prepared = await prepareImage(item.dataUrl, quad, item.rotation ?? 0, 2000, true);
  if (signal.cancelled) throw new AiFailure('Cancelled.', 'cancelled');
  const img = toImg(prepared.dataUrl);
  const s = aiOpts(project);
  const runs = project.settings.consistencyRuns;
  let plan: PlanRecognition | undefined, plan2: PlanRecognition | undefined, detail: DetailRecognition | undefined;
  progress(runs > 1 ? `Reading the drawing (${runs} independent passes)` : 'Reading the drawing', 0.15);
  if (kind === 'floor-plan' || kind === 'enlarged-plan' || kind === 'site-plan') {
    const calls = Array.from({ length: runs }, () => api.plan(img, kind, item.hint, s));
    const res = await Promise.all(calls);
    const ok = res.filter((r) => r.ok) as { ok: true; value: PlanRecognition }[];
    if (!ok.length) unwrap(res[0]);
    plan = ok[0].value;
    plan2 = ok[1]?.value;
  } else {
    detail = unwrap(await api.detail(img, item.hint, s));
  }
  if (signal.cancelled) throw new AiFailure('Cancelled.', 'cancelled');

  // ---- pass B: zoomed handwriting crops
  progress('Checking handwriting up close', 0.65);
  const W = prepared.width,
    H = prepared.height;
  type Item = { key: string; text: string; box: { x: number; y: number; w: number; h: number } };
  const items: Item[] = [];
  const box = (x: number, y: number, w: number, h: number) => ({ x: ((x - w / 2) / 1000) * W, y: ((y - h / 2) / 1000) * H, w: (Math.max(w, 12) / 1000) * W, h: (Math.max(h, 12) / 1000) * H });
  if (plan) {
    plan.dimensions.forEach((d, i) => items.push({ key: `d${i}`, text: d.text, box: box(d.textX, d.textY, d.textW, d.textH) }));
    plan.rooms.forEach((r, i) => items.push({ key: `r${i}`, text: r.name, box: box(r.x, r.y, r.textW, r.textH) }));
    plan.notes.forEach((n, i) => items.push({ key: `n${i}`, text: n.text, box: box(n.x, n.y, n.textW, n.textH) }));
  } else if (detail) {
    detail.dimensions.forEach((d, i) => items.push({ key: `d${i}`, text: d.text, box: box(d.textX, d.textY, d.textW, d.textH) }));
    detail.labels.forEach((l, i) => items.push({ key: `l${i}`, text: l.text, box: box(l.x, l.y, l.textW, l.textH) }));
  }
  const readings: ReadingIn[] = [];
  const im = await loadImage(prepared.dataUrl);
  const batches: Item[][] = [];
  for (let i = 0; i < items.length; i += 16) batches.push(items.slice(i, i + 16));
  let done = 0;
  await Promise.all(
    batches.map(async (b) => {
      const crops = await Promise.all(b.map((it) => crop(im, it.box)));
      const r = await api.read(crops.map(toImg), b.map((it) => it.text), s);
      if (!r.ok && (BLOCKING.has(r.kind) || r.kind === 'cancelled')) throw new AiFailure(r.error, r.kind);
      b.forEach((it, j) => {
        const got = r.ok ? r.value.readings.find((x) => x.index === j) : undefined;
        const first = it.text;
        if (!got) {
          readings.push({ key: it.key, text: first, original: first, alternatives: [], confidence: 0.7, bbox: it.box });
          return;
        }
        const agree = normalizeDimText(got.text).toLowerCase() === normalizeDimText(first).toLowerCase();
        const alts = [...new Set([...(agree ? [] : [first]), ...got.alternatives])].filter((a) => a && a !== got.text).slice(0, 3);
        readings.push({ key: it.key, text: got.text, original: first, alternatives: alts, confidence: agree ? Math.max(0.9, got.confidence) : Math.min(0.75, got.confidence), bbox: it.box });
      });
      done += b.length;
      progress('Checking handwriting up close', 0.65 + 0.3 * (done / Math.max(1, items.length)));
    })
  );

  progress('Building the drawing', 0.97);
  const sketch = { dataUrl: prepared.dataUrl, width: W, height: H, originalName: item.name };
  const name = item.title || item.triage?.title || item.name.replace(/\.[^.]+$/, '');
  if (plan) {
    const floors = floorsOf(project);
    const order = item.levelOrder ?? floors.length;
    return buildPlanDrawing(project, { kind, name, sketch, plan, plan2, readings, level: { order, ceilingHeight: 96, floorFraming: 11.875 } });
  }
  return buildDetailDrawing({ kind, name, sketch, detail, readings });
}
