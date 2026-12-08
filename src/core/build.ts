// Build a project drawing from AI recognition output (pixel space -> topology + hints + dimensions).
import type {
  Drawing,
  DrawingKind,
  Plan,
  PlanNode,
  Wall,
  Opening,
  Dimension,
  DimRef,
  Pt,
  Reading,
  Project,
  Detail2D,
  DPoint,
  DPrim,
  DDim,
  FixtureKind,
  CabinetTier,
  DoorStyle,
  WindowStyle,
  LevelInfo,
} from './types';
import type { PlanRecognition, DetailRecognition } from './ai/schemas';
import { parseDimText, parseOpeningSize, type DefaultUnit } from './units';
import { dist, distToSegment, projectT, lerp, segIntersect, median, pointInPolygon, uid, sub, dot, norm, leftNormal } from './geometry';
import { planarFaces, wallOrientHint } from './plan';
import { FIXTURE_SIZES, defaultDoorWidth } from './defaults';
import { CAB } from './rules/cabinets';

export interface ReadingIn {
  key: string; // d3, r1, n2, l4 ...
  text: string;
  original: string;
  alternatives: string[];
  confidence: number;
  bbox: { x: number; y: number; w: number; h: number };
}

export interface BuildInput {
  kind: DrawingKind;
  name: string;
  sketch: { dataUrl: string; width: number; height: number; originalName?: string };
  plan?: PlanRecognition;
  plan2?: PlanRecognition; // second run for the consistency check
  detail?: DetailRecognition;
  readings?: ReadingIn[];
  level?: LevelInfo;
}

const P = (x: number, y: number, W: number, H: number): Pt => ({ x: (x / 1000) * W, y: (y / 1000) * H });

// ============================================================ floor / enlarged plans

interface Seg {
  ai: string;
  p1: Pt;
  p2: Pt;
  kind: 'exterior' | 'interior' | 'low-wall';
  label: string | null;
  conf: number;
}

export function mergeRuns(a: PlanRecognition, b: PlanRecognition | undefined): { rec: PlanRecognition; conf: Map<string, number> } {
  const conf = new Map<string, number>();
  if (!b) {
    for (const w of a.walls) conf.set(w.id, 0.9);
    return { rec: a, conf };
  }
  const tol = 25; // 2.5% of the frame
  const near = (w: (typeof a.walls)[number], v: (typeof a.walls)[number]) => {
    const d1 = Math.hypot(w.x1 - v.x1, w.y1 - v.y1) + Math.hypot(w.x2 - v.x2, w.y2 - v.y2);
    const d2 = Math.hypot(w.x1 - v.x2, w.y1 - v.y2) + Math.hypot(w.x2 - v.x1, w.y2 - v.y1);
    return Math.min(d1, d2) < tol * 2;
  };
  // a wall matches if some wall in the other run covers it (allowing different splitting)
  const covered = (w: (typeof a.walls)[number], others: typeof a.walls) =>
    others.some((v) => near(w, v)) ||
    others.some((v) => {
      const s1 = { x: v.x1, y: v.y1 },
        s2 = { x: v.x2, y: v.y2 };
      return distToSegment({ x: w.x1, y: w.y1 }, s1, s2) < tol && distToSegment({ x: w.x2, y: w.y2 }, s1, s2) < tol;
    });
  const walls = [...a.walls];
  for (const w of a.walls) conf.set(w.id, covered(w, b.walls) ? 0.95 : 0.5);
  let n = 0;
  for (const v of b.walls)
    if (!covered(v, a.walls)) {
      const id = `${v.id}_r2_${n++}`;
      walls.push({ ...v, id });
      conf.set(id, 0.5);
    }
  const openings = [...a.openings];
  for (const o of b.openings) {
    if (a.openings.some((p) => Math.hypot(p.x - o.x, p.y - o.y) < 20)) continue;
    // map wall id by nearest wall in merged set
    let best = '';
    let bd = Infinity;
    for (const w of walls) {
      const d = distToSegment({ x: o.x, y: o.y }, { x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 });
      if (d < bd) {
        bd = d;
        best = w.id;
      }
    }
    if (bd < 20) openings.push({ ...o, wallId: best });
  }
  return { rec: { ...a, walls, openings }, conf };
}

export function buildPlanDrawing(project: Project, input: BuildInput): Drawing {
  const W = input.sketch.width,
    H = input.sketch.height;
  const M = Math.max(W, H);
  const { rec, conf } = mergeRuns(input.plan!, input.plan2);
  const unit: DefaultUnit = input.kind === 'enlarged-plan' ? 'in' : 'ft';

  // ---- 1. segments in pixels, straightened
  let segs: Seg[] = rec.walls
    .map((w) => ({ ai: w.id, p1: P(w.x1, w.y1, W, H), p2: P(w.x2, w.y2, W, H), kind: w.kind, label: w.label, conf: conf.get(w.id) ?? 0.9 }))
    .filter((s) => dist(s.p1, s.p2) > M * 0.004);
  for (const s of segs) straighten(s);

  // ---- 2. align nearly-equal coordinates of parallel walls
  alignCoords(segs, 'h', M * 0.006);
  alignCoords(segs, 'v', M * 0.006);

  // ---- 3. T-junctions and crossings
  const tolE = M * 0.01;
  const splits = new Map<number, number[]>();
  const addSplit = (i: number, t: number) => {
    if (!splits.has(i)) splits.set(i, []);
    splits.get(i)!.push(t);
  };
  for (let i = 0; i < segs.length; i++)
    for (const endKey of ['p1', 'p2'] as const) {
      const e = segs[i][endKey];
      let best: { j: number; t: number; d: number } | null = null;
      for (let j = 0; j < segs.length; j++) {
        if (i === j) continue;
        const s = segs[j];
        const L = dist(s.p1, s.p2);
        const t = projectT(e, s.p1, s.p2);
        const margin = tolE / L;
        if (t <= margin || t >= 1 - margin) continue;
        const d = distToSegment(e, s.p1, s.p2);
        if (d < tolE && (!best || d < best.d)) best = { j, t, d };
      }
      if (best) {
        const s = segs[best.j];
        const q = lerp(s.p1, s.p2, best.t);
        segs[i][endKey] = q;
        addSplit(best.j, best.t);
      }
    }
  for (let i = 0; i < segs.length; i++)
    for (let j = i + 1; j < segs.length; j++) {
      const x = segIntersect(segs[i].p1, segs[i].p2, segs[j].p1, segs[j].p2);
      if (!x) continue;
      if (x.t > 0.03 && x.t < 0.97 && x.u > 0.03 && x.u < 0.97) {
        addSplit(i, x.t);
        addSplit(j, x.u);
      }
    }
  const split: Seg[] = [];
  segs.forEach((s, i) => {
    const ts = [0, ...(splits.get(i) ?? []).sort((a, b) => a - b), 1];
    for (let k = 0; k < ts.length - 1; k++) {
      if (ts[k + 1] - ts[k] < 1e-4) continue;
      split.push({ ...s, p1: lerp(s.p1, s.p2, ts[k]), p2: lerp(s.p1, s.p2, ts[k + 1]) });
    }
  });
  segs = split;

  // ---- 4. cluster endpoints into nodes
  const nodesPx: { p: Pt; n: number }[] = [];
  const nodeFor = (p: Pt): number => {
    let bi = -1,
      bd = Infinity;
    nodesPx.forEach((n, i) => {
      const d = dist(n.p, p);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    if (bi >= 0 && bd < tolE) {
      const n = nodesPx[bi];
      n.p = { x: (n.p.x * n.n + p.x) / (n.n + 1), y: (n.p.y * n.n + p.y) / (n.n + 1) };
      n.n++;
      return bi;
    }
    nodesPx.push({ p: { ...p }, n: 1 });
    return nodesPx.length - 1;
  };
  const edges: { a: number; b: number; seg: Seg }[] = [];
  for (const s of segs) {
    const a = nodeFor(s.p1),
      b = nodeFor(s.p2);
    if (a === b) continue;
    if (edges.some((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a))) continue;
    edges.push({ a, b, seg: s });
  }
  // re-orthogonalise: group nodes joined by vertical / horizontal edges and average their shared coordinate
  const orth = (axis: 'x' | 'y') => {
    const parent = nodesPx.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (const e of edges) {
      const pa = nodesPx[e.a].p,
        pb = nodesPx[e.b].p;
      const isV = Math.abs(pa.x - pb.x) < Math.abs(pa.y - pb.y) * Math.tan((8 * Math.PI) / 180);
      const isH = Math.abs(pa.y - pb.y) < Math.abs(pa.x - pb.x) * Math.tan((8 * Math.PI) / 180);
      if ((axis === 'x' && isV) || (axis === 'y' && isH)) parent[find(e.a)] = find(e.b);
    }
    const sums = new Map<number, { s: number; n: number }>();
    nodesPx.forEach((n, i) => {
      const r = find(i);
      const e = sums.get(r) ?? { s: 0, n: 0 };
      e.s += n.p[axis];
      e.n++;
      sums.set(r, e);
    });
    nodesPx.forEach((n, i) => {
      const e = sums.get(find(i))!;
      n.p[axis] = e.s / e.n;
    });
  };
  orth('x');
  orth('y');

  // ---- 5. scale (pixels per inch)
  const pxPerIn = estimateScale(rec, W, H, unit, nodesPx.map((n) => n.p), input.kind);
  const toH = (p: Pt): Pt => ({ x: p.x / pxPerIn, y: p.y / pxPerIn });

  // ---- 6. entities
  const nodeIds = nodesPx.map(() => uid('n'));
  const nodes: PlanNode[] = nodesPx.map((n, i) => {
    const h = toH(n.p);
    return { id: nodeIds[i], hx: h.x, hy: h.y, x: h.x, y: h.y };
  });
  const wallsArr: (Wall & { _seg: Seg })[] = edges.map((e) => ({
    id: uid('w'),
    a: nodeIds[e.a],
    b: nodeIds[e.b],
    kind: e.seg.kind === 'low-wall' ? 'low-wall' : 'wall',
    typeId: e.seg.kind === 'exterior' ? 'EXT-S4' : 'INT-4',
    exterior: e.seg.kind === 'exterior',
    label: e.seg.label ?? undefined,
    prov: { source: 'ai', confidence: e.seg.conf },
    _seg: e.seg,
  }));
  const plan: Plan = { nodes, walls: [], openings: [], rooms: [], fixtures: [], cabinetRuns: [], stairs: [], dimensions: [], notes: [], site: [] };
  plan.walls = wallsArr.map(({ _seg, ...w }) => w);
  const nodeHint = new Map(nodes.map((n) => [n.id, { x: n.hx, y: n.hy }]));

  // rooms
  const readingsOut: Reading[] = [];
  const rd = (key: string) => input.readings?.find((r) => r.key === key);
  rec.rooms.forEach((r, i) => {
    const h = toH(P(r.x, r.y, W, H));
    const id = uid('r');
    const reading = rd(`r${i}`);
    plan.rooms.push({ id, name: reading?.text ?? r.name, hx: h.x, hy: h.y, prov: { source: 'ai', confidence: reading?.confidence ?? 0.9 } });
    if (reading) readingsOut.push(toReading(reading, { kind: 'room', id }));
  });

  // openings
  let doorN = 1,
    winN = 0;
  const faces = planarFaces(nodeHint, plan.walls.filter((w) => w.kind !== 'low-wall'));
  const roomNameAt = (p: Pt) => {
    for (const f of faces) {
      if (f.area <= 0) continue;
      const poly = f.verts.map((v) => nodeHint.get(v)!);
      if (!pointInPolygon(p, poly)) continue;
      const r = plan.rooms.find((r) => pointInPolygon({ x: r.hx, y: r.hy }, poly));
      return r?.name ?? '';
    }
    return '';
  };
  for (const o of rec.openings) {
    const c = P(o.x, o.y, W, H);
    // candidate walls: from the same AI wall if possible, else nearest
    const cands = wallsArr.filter((w) => w._seg.ai === o.wallId);
    const pool = cands.length ? cands : wallsArr;
    let best: (typeof wallsArr)[number] | null = null;
    let bd = Infinity;
    for (const w of pool) {
      const a = nodesPx[nodeIds.indexOf(w.a)].p,
        b = nodesPx[nodeIds.indexOf(w.b)].p;
      const d = distToSegment(c, a, b);
      if (d < bd) {
        bd = d;
        best = w;
      }
    }
    if (!best || bd > M * 0.04) continue;
    const a = nodesPx[nodeIds.indexOf(best.a)].p,
      b = nodesPx[nodeIds.indexOf(best.b)].p;
    const t = Math.max(0, Math.min(1, projectT(c, a, b)));
    const segDir = norm(sub(b, a));
    const aiDir = norm(sub(P(rec.walls.find((w) => w.id === o.wallId)?.x2 ?? o.x, rec.walls.find((w) => w.id === o.wallId)?.y2 ?? o.y, W, H), P(rec.walls.find((w) => w.id === o.wallId)?.x1 ?? o.x, rec.walls.find((w) => w.id === o.wallId)?.y1 ?? o.y, W, H)));
    const same = dot(segDir, aiDir) >= 0;
    const isDoor = o.kind !== 'window';
    const wallH = { a: nodeHint.get(best.a)!, b: nodeHint.get(best.b)! };
    const centerH = lerp(wallH.a, wallH.b, t);
    const n = leftNormal(norm(sub(wallH.b, wallH.a)));
    const roomName = roomNameAt({ x: centerH.x + n.x * 18, y: centerH.y + n.y * 18 }) || roomNameAt({ x: centerH.x - n.x * 18, y: centerH.y - n.y * 18 });
    const isExt = best._seg.kind === 'exterior';
    const parsed = o.sizeText ? parseOpeningSize(o.sizeText) : null;
    const estW = (o.width / 1000) * (Math.abs(segDir.x) > Math.abs(segDir.y) ? W : H) / pxPerIn;
    let width: number;
    if (parsed) width = parsed.w;
    else if (isDoor) width = o.style === 'garage' ? snapTo(estW, [96, 108, 192, 216]) : snapTo(estW, o.style === 'double' || o.style === 'sliding' ? [48, 60, 72, 96] : [24, 28, 30, 32, 36]);
    else width = Math.max(18, Math.round(estW / 6) * 6);
    if (isDoor && !parsed && !(estW > 10 && estW < 200)) width = defaultDoorWidth(roomName, isExt);
    const style = (o.kind === 'opening' ? 'cased-opening' : o.style) as DoorStyle | WindowStyle;
    const doorStyles = ['swing', 'double', 'pocket', 'bifold', 'sliding', 'barn', 'garage', 'cased-opening'];
    const kind: 'door' | 'window' = isDoor ? 'door' : 'window';
    const fixedStyle = kind === 'door' ? (doorStyles.includes(style) ? style : 'swing') : doorStyles.includes(style) ? 'double-hung' : style;
    const height = parsed?.h ?? (kind === 'door' ? (fixedStyle === 'garage' ? 84 : project.settings.doorHeight) : 48);
    let swing: 1 | -1 = 1;
    if (o.swingSide !== 'none') swing = (o.swingSide === 'left') === same ? 1 : -1;
    else if (kind === 'door') swing = roomNameAt({ x: centerH.x + n.x * 18, y: centerH.y + n.y * 18 }) ? 1 : -1;
    const hinge: 'a' | 'b' = o.hinge === 'none' ? 'a' : (o.hinge === 'start') === same ? 'a' : 'b';
    plan.openings.push({
      id: uid('o'),
      wallId: best.id,
      kind,
      style: fixedStyle as DoorStyle | WindowStyle,
      t,
      width,
      height,
      sill: kind === 'window' ? Math.max(0, project.settings.windowHeadHeight - height) : 0,
      hinge,
      swing,
      mark: kind === 'door' ? String(((input.level?.order ?? 0) + 1) * 100 + doorN++) : String.fromCharCode(65 + (winN++ % 26)) + (winN > 26 ? String(Math.floor((winN - 1) / 26)) : ''),
      sizeText: o.sizeText ?? undefined,
      prov: { source: 'ai', confidence: 0.85 },
    });
  }

  // fixtures
  const frontRot = { down: 0, left: 90, up: 180, right: 270 } as const;
  for (const f of rec.fixtures) {
    const c = toH(P(f.x, f.y, W, H));
    const rot = frontRot[f.front];
    const horiz = rot === 0 || rot === 180;
    const wEst = ((f.width / 1000) * (horiz ? W : H)) / pxPerIn;
    const dEst = ((f.depth / 1000) * (horiz ? H : W)) / pxPerIn;
    const [dw, dd] = FIXTURE_SIZES[f.kind as FixtureKind] ?? [24, 24];
    const pick = (est: number, def: number) => (est > def * 0.7 && est < def * 1.4) || !(est > 6) ? def : Math.round(est);
    plan.fixtures.push({ id: uid('f'), kind: f.kind as FixtureKind, hx: c.x, hy: c.y, rotation: rot, width: pick(wEst, dw), depth: pick(dEst, dd), label: f.label ?? undefined, prov: { source: 'ai', confidence: 0.85 } });
  }

  // cabinets
  for (const c of rec.cabinets) {
    const a = toH(P(c.x1, c.y1, W, H)),
      b = toH(P(c.x2, c.y2, W, H));
    const d = norm(sub(b, a));
    const front = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } }[c.front];
    const side: 1 | -1 = dot(leftNormal(d), front) >= 0 ? 1 : -1;
    const tier = c.tier as CabinetTier;
    const stdDepth = tier === 'upper' ? CAB.upperDepth : tier === 'vanity' ? CAB.vanityDepth : tier === 'built-in' ? 0 : CAB.baseDepth;
    const estDepth = ((c.depth / 1000) * (Math.abs(front.x) > 0 ? W : H)) / pxPerIn;
    const depth = stdDepth && estDepth > stdDepth * 0.6 && estDepth < stdDepth * 1.5 ? stdDepth : Math.max(12, Math.round(estDepth));
    plan.cabinetRuns.push({
      id: uid('c'),
      tier,
      ha: a,
      hb: b,
      side,
      depth,
      units: [],
      autoLayout: tier !== 'built-in',
      label: c.label ?? undefined,
      prov: { source: 'ai', confidence: 0.85 },
    });
    if (tier === 'built-in') {
      const run = plan.cabinetRuns[plan.cabinetRuns.length - 1];
      run.units = [{ kind: /dwr|drawer/i.test(c.label ?? '') ? 'drawers' : /shoe|shel|book/i.test(c.label ?? '') ? 'open' : 'door', width: dist(a, b), label: c.label ?? undefined }];
    }
  }

  // stairs
  for (const s of rec.stairs) {
    const a = toH(P(s.x1, s.y1, W, H)),
      b = toH(P(s.x2, s.y2, W, H));
    const goesDown = !!s.label && /^(dn|down)/i.test(s.label.trim());
    plan.stairs.push({
      id: uid('s'),
      hx1: Math.min(a.x, b.x),
      hy1: Math.min(a.y, b.y),
      hx2: Math.max(a.x, b.x),
      hy2: Math.max(a.y, b.y),
      dir: s.upDirection,
      goesDown,
      shape: 'straight',
      treadDepth: 10.5,
      label: s.label ?? undefined,
      prov: { source: 'ai', confidence: 0.85 },
    });
  }

  // notes
  rec.notes.forEach((n, i) => {
    const h = toH(P(n.x, n.y, W, H));
    const id = uid('t');
    const reading = rd(`n${i}`);
    plan.notes.push({
      id,
      text: reading?.text ?? n.text,
      hx: h.x,
      hy: h.y,
      leader: n.leaderX !== null && n.leaderY !== null ? (() => {
        const l = toH(P(n.leaderX!, n.leaderY!, W, H));
        return { hx: l.x, hy: l.y };
      })() : undefined,
      prov: { source: 'ai', confidence: reading?.confidence ?? 0.85 },
    });
    if (reading) readingsOut.push(toReading(reading, { kind: 'note', id }));
  });

  // site
  for (const s of rec.siteAreas)
    if (s.points.length >= 3)
      plan.site.push({ id: uid('a'), kind: s.kind, label: s.label ?? undefined, pts: s.points.map((p) => toH(P(p.x, p.y, W, H))), prov: { source: 'ai', confidence: 0.8 } });

  // dimensions
  const outer = faces.filter((f) => f.area < 0).map((f) => f.verts.map((v) => nodeHint.get(v)!));
  rec.dimensions.forEach((d, i) => {
    const reading = rd(`d${i}`);
    const text = reading?.text ?? d.text;
    const parsed = parseDimText(text, unit);
    const p1 = toH(P(d.x1, d.y1, W, H)),
      p2 = toH(P(d.x2, d.y2, W, H));
    const tpos = toH(P(d.textX, d.textY, W, H));
    const made: Dimension[] = [];
    if (parsed.kind === 'pair' || (d.kind === 'room-size' && parsed.kind === 'length' && false)) {
      made.push(...roomSizeDims(plan, nodeHint, faces, tpos, parsed.pair!, text));
    } else if (parsed.kind === 'length' || parsed.kind === 'unknown') {
      const axis: 'x' | 'y' = d.orientation === 'horizontal' ? 'x' : 'y';
      const dim = attachDim(plan, nodeHint, outer, axis, p1, p2, parsed.kind === 'length' ? parsed.value! : null, text, d.kind, tpos);
      if (dim) made.push(dim);
    }
    for (const m of made) plan.dimensions.push(m);
    if (reading && made.length) {
      const r = toReading(reading, { kind: 'dimension', id: made[0].id });
      readingsOut.push(r);
      for (const m of made) m.readingId = r.id;
    }
  });

  return {
    id: uid('dw'),
    name: input.name,
    kind: input.kind,
    sketch: { dataUrl: input.sketch.dataUrl, width: W, height: H, pxPerInch: pxPerIn, originalName: input.sketch.originalName },
    level: input.kind === 'floor-plan' ? input.level ?? { order: 0, ceilingHeight: 96, floorFraming: 11.875 } : undefined,
    plan,
    readings: readingsOut,
    dismissedFlags: [],
  };
}

function toReading(r: ReadingIn, target: Reading['target']): Reading {
  return { id: uid('rd'), text: r.text, original: r.original, alternatives: r.alternatives, confidence: r.confidence, bbox: r.bbox, target, accepted: false };
}

function snapTo(v: number, options: number[]): number {
  let best = options[0];
  for (const o of options) if (Math.abs(o - v) < Math.abs(best - v)) best = o;
  return best;
}

function straighten(s: { p1: Pt; p2: Pt }) {
  const dx = s.p2.x - s.p1.x,
    dy = s.p2.y - s.p1.y;
  const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  const a = ((ang % 180) + 180) % 180;
  const near = (t: number, tol: number) => Math.abs(a - t) < tol;
  if (near(0, 8) || near(180, 8)) {
    const y = (s.p1.y + s.p2.y) / 2;
    s.p1.y = y;
    s.p2.y = y;
  } else if (near(90, 8)) {
    const x = (s.p1.x + s.p2.x) / 2;
    s.p1.x = x;
    s.p2.x = x;
  } else if (near(45, 6) || near(135, 6)) {
    const L = Math.hypot(dx, dy) / Math.SQRT2;
    s.p2 = { x: s.p1.x + Math.sign(dx) * L, y: s.p1.y + Math.sign(dy) * L };
  }
}

function alignCoords(segs: { p1: Pt; p2: Pt }[], o: 'h' | 'v', tol: number) {
  const list = segs.filter((s) => (o === 'h' ? Math.abs(s.p1.y - s.p2.y) < 1e-6 : Math.abs(s.p1.x - s.p2.x) < 1e-6));
  const key = (s: { p1: Pt }) => (o === 'h' ? s.p1.y : s.p1.x);
  list.sort((a, b) => key(a) - key(b));
  let group: typeof list = [];
  const flush = () => {
    if (group.length > 1) {
      // only merge if they overlap or nearly touch along the other axis (collinear pieces)
      const v = group.reduce((s, g) => s + key(g), 0) / group.length;
      for (const g of group) {
        if (o === 'h') g.p1.y = g.p2.y = v;
        else g.p1.x = g.p2.x = v;
      }
    }
    group = [];
  };
  for (const s of list) {
    if (group.length && key(s) - key(group[group.length - 1]) > tol) flush();
    group.push(s);
  }
  flush();
}

function estimateScale(rec: PlanRecognition, W: number, H: number, unit: DefaultUnit, pts: Pt[], kind: DrawingKind): number {
  const ratios: number[] = [];
  const overall: number[] = [];
  for (const d of rec.dimensions) {
    if (d.kind === 'room-size' || d.kind === 'opening') continue;
    const p = parseDimText(d.text, unit);
    if (p.kind !== 'length' || !p.value || p.value < 6) continue;
    const px = d.orientation === 'horizontal' ? (Math.abs(d.x2 - d.x1) / 1000) * W : (Math.abs(d.y2 - d.y1) / 1000) * H;
    if (px < 5) continue;
    ratios.push(px / p.value);
    if (d.kind === 'overall') overall.push(px / p.value);
  }
  if (overall.length) return median(overall);
  if (ratios.length) return median(ratios);
  if (rec.scale.gridSquareSize && rec.scale.gridSquareFeet) return ((rec.scale.gridSquareSize / 1000) * W) / (rec.scale.gridSquareFeet * 12);
  const xs = pts.map((p) => p.x),
    ys = pts.map((p) => p.y);
  const ext = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1);
  return ext / (kind === 'enlarged-plan' ? 180 : 480);
}

/** Attach a dimension measured along `axis` between hint points p1, p2 to walls (or openings). */
export function attachDim(
  plan: Plan,
  nodeHint: Map<string, Pt>,
  outer: Pt[][],
  axis: 'x' | 'y',
  p1: Pt,
  p2: Pt,
  value: number | null,
  raw: string,
  kind: string,
  textPos: Pt
): Dimension | null {
  const perp = (p: Pt) => (axis === 'x' ? p.y : p.x);
  const along = (p: Pt) => (axis === 'x' ? p.x : p.y);
  const [lo, hi] = along(p1) <= along(p2) ? [p1, p2] : [p2, p1];
  const span = Math.abs(along(hi) - along(lo));
  const tol = Math.max(18, span * 0.08);
  const midPerp = (perp(p1) + perp(p2)) / 2;
  const insideBuilding = outer.some((o) => pointInPolygon(axis === 'x' ? { x: (lo.x + hi.x) / 2, y: midPerp } : { x: midPerp, y: (lo.y + hi.y) / 2 }, o));
  const want = axis === 'x' ? 'v' : 'h';
  const cands = plan.walls.filter((w) => w.kind !== 'separator' && wallOrientHint(plan, w) === want);
  const pick = (p: Pt, isLow: boolean): DimRef | null => {
    let best: { w: Wall; score: number } | null = null;
    for (const w of cands) {
      const a = nodeHint.get(w.a)!,
        b = nodeHint.get(w.b)!;
      const pos = along(a);
      const dAlong = Math.abs(pos - along(p));
      if (dAlong > tol) continue;
      const pmin = Math.min(perp(a), perp(b)),
        pmax = Math.max(perp(a), perp(b));
      const dPerp = perp(p) < pmin ? pmin - perp(p) : perp(p) > pmax ? perp(p) - pmax : 0;
      const score = dAlong + dPerp * 0.15;
      if (!best || score < best.score) best = { w, score };
    }
    if (!best) return null;
    const ext = best.w.exterior;
    let face: 'min' | 'max';
    if (!insideBuilding && ext) face = isLow ? 'min' : 'max'; // outside face of exterior walls
    else face = isLow ? 'max' : 'min'; // face toward the other end (clear space)
    return { kind: 'wall', id: best.w.id, face };
  };
  let from = pick(lo, true);
  let to = pick(hi, false);
  // try openings when the dimension is about an opening
  if (kind === 'opening' || !from || !to) {
    const ops = plan.openings;
    const opRef = (p: Pt): DimRef | null => {
      for (const o of ops) {
        const w = plan.walls.find((x) => x.id === o.wallId)!;
        const a = nodeHint.get(w.a)!,
          b = nodeHint.get(w.b)!;
        if (wallOrientHint(plan, w) !== (axis === 'x' ? 'h' : 'v')) continue;
        const c = lerp(a, b, o.t);
        const half = o.width / 2;
        for (const [at, pos] of [
          ['min', along(c) - half],
          ['max', along(c) + half],
          ['center', along(c)],
        ] as const)
          if (Math.abs(pos - along(p)) < 6 && Math.abs(perp(c) - perp(p)) < 48) return { kind: 'opening', id: o.id, at };
      }
      return null;
    };
    const fo = opRef(lo),
      to2 = opRef(hi);
    if (fo && to2 && fo.kind === 'opening' && to2.kind === 'opening' && fo.id === to2.id && value) {
      const op = plan.openings.find((o) => o.id === fo.id)!;
      op.width = value; // dimension of the opening itself
      return null;
    }
    if (!from && fo) from = fo;
    if (!to && to2) to = to2;
  }
  if (!from || !to) {
    // keep as an unattached annotation so the user can see and fix it
    from = from ?? { kind: 'node', id: '' };
    to = to ?? { kind: 'node', id: '' };
  }
  const priority = kind === 'overall' ? 30 : kind === 'chain' ? 20 : kind === 'opening' ? 10 : 15;
  return {
    id: uid('d'),
    axis,
    from,
    to,
    value,
    raw,
    kind: (['overall', 'chain', 'room', 'opening', 'other'].includes(kind) ? kind : 'other') as Dimension['kind'],
    perpHint: insideBuilding ? perp(textPos) : midPerp,
    priority,
    prov: { source: 'ai', confidence: 0.85 },
  };
}

function roomSizeDims(plan: Plan, nodeHint: Map<string, Pt>, faces: ReturnType<typeof planarFaces>, at: Pt, pair: [number | null, number | null], raw: string): Dimension[] {
  const face = faces.find((f) => f.area > 0 && pointInPolygon(at, f.verts.map((v) => nodeHint.get(v)!)));
  if (!face) return [];
  const walls = [...new Set(face.edges)].map((id) => plan.walls.find((w) => w.id === id)!).filter(Boolean);
  const nearest = (o: 'h' | 'v', dirSign: 1 | -1) => {
    let best: { w: Wall; d: number } | null = null;
    for (const w of walls) {
      if (wallOrientHint(plan, w) !== o) continue;
      const a = nodeHint.get(w.a)!,
        b = nodeHint.get(w.b)!;
      const pos = o === 'v' ? a.x : a.y;
      const p = o === 'v' ? at.x : at.y;
      const span = o === 'v' ? [Math.min(a.y, b.y), Math.max(a.y, b.y)] : [Math.min(a.x, b.x), Math.max(a.x, b.x)];
      const q = o === 'v' ? at.y : at.x;
      if (q < span[0] - 6 || q > span[1] + 6) continue;
      const d = (pos - p) * dirSign;
      if (d > 0 && (!best || d < best.d)) best = { w, d };
    }
    return best;
  };
  const L = nearest('v', -1),
    R = nearest('v', 1),
    T = nearest('h', -1),
    B = nearest('h', 1);
  const wHint = L && R ? L.d + R.d : null;
  const hHint = T && B ? T.d + B.d : null;
  let [vx, vy] = pair;
  // assign the pair to axes to best match the sketch proportions
  if (wHint && hHint && vx && vy && Math.abs(vx - wHint) + Math.abs(vy - hHint) > Math.abs(vy - wHint) + Math.abs(vx - hHint)) [vx, vy] = [vy, vx];
  const out: Dimension[] = [];
  const mk = (axis: 'x' | 'y', lo: Wall, hi: Wall, v: number | null) =>
    out.push({
      id: uid('d'),
      axis,
      from: { kind: 'wall', id: lo.id, face: 'max' },
      to: { kind: 'wall', id: hi.id, face: 'min' },
      value: v,
      raw,
      kind: 'room',
      perpHint: axis === 'x' ? at.y + 10 : at.x + 10,
      priority: 20,
      prov: { source: 'ai', confidence: 0.8 },
    });
  if (L && R) mk('x', L.w, R.w, vx);
  if (T && B) mk('y', T.w, B.w, vy);
  return out;
}

// ============================================================ details / elevations

export function buildDetailDrawing(input: BuildInput): Drawing {
  const W = input.sketch.width,
    H = input.sketch.height;
  const M = Math.max(W, H);
  const rec = input.detail!;
  // collect points (pixels) with snapping of x and y coordinates
  const raw: { p: Pt }[] = [];
  const primPts: number[][] = [];
  for (const pr of rec.primitives) {
    const idx: number[] = [];
    let pts = pr.points.map((p) => P(p.x, p.y, W, H));
    if (pr.type === 'line' && pts.length >= 2) {
      const s = { p1: pts[0], p2: pts[pts.length - 1] };
      straighten(s);
      pts = [s.p1, s.p2];
    }
    for (const p of pts) {
      raw.push({ p });
      idx.push(raw.length - 1);
    }
    primPts.push(idx);
  }
  // snap coordinates into clusters
  const tol = M * 0.006;
  const snapAxis = (axis: 'x' | 'y') => {
    const order = raw.map((r, i) => i).sort((a, b) => raw[a].p[axis] - raw[b].p[axis]);
    let group: number[] = [];
    const flush = () => {
      if (!group.length) return;
      const v = group.reduce((s, i) => s + raw[i].p[axis], 0) / group.length;
      for (const i of group) raw[i].p[axis] = v;
      group = [];
    };
    for (const i of order) {
      if (group.length && raw[i].p[axis] - raw[group[group.length - 1]].p[axis] > tol) flush();
      group.push(i);
    }
    flush();
  };
  snapAxis('x');
  snapAxis('y');
  // scale from dimensions (inches by default)
  const ratios: number[] = [];
  for (const d of rec.dimensions) {
    const p = parseDimText(d.text, 'in');
    if (p.kind !== 'length' || !p.value) continue;
    const px = d.orientation === 'horizontal' ? (Math.abs(d.x2 - d.x1) / 1000) * W : (Math.abs(d.y2 - d.y1) / 1000) * H;
    if (px > 5) ratios.push(px / p.value);
  }
  const pxPerIn = ratios.length ? median(ratios) : M / 72;
  // dedupe points
  const points: DPoint[] = [];
  const mapIdx = new Map<number, string>();
  raw.forEach((r, i) => {
    const h = { x: r.p.x / pxPerIn, y: r.p.y / pxPerIn };
    const ex = points.find((q) => Math.abs(q.hx - h.x) < 1e-6 && Math.abs(q.hy - h.y) < 1e-6);
    if (ex) mapIdx.set(i, ex.id);
    else {
      const id = uid('p');
      points.push({ id, hx: h.x, hy: h.y });
      mapIdx.set(i, id);
    }
  });
  const prims: DPrim[] = rec.primitives.map((pr, k) => ({
    id: uid('g'),
    type: pr.type,
    pts: primPts[k].map((i) => mapIdx.get(i)!),
    style: pr.style,
    fill: pr.fill,
    label: pr.label ?? undefined,
  }));
  const readingsOut: Reading[] = [];
  const rd = (key: string) => input.readings?.find((r) => r.key === key);
  const dims: DDim[] = [];
  rec.dimensions.forEach((d, i) => {
    const reading = rd(`d${i}`);
    const text = reading?.text ?? d.text;
    const parsed = parseDimText(text, 'in');
    if (parsed.kind !== 'length' && parsed.kind !== 'unknown') return;
    const axis: 'x' | 'y' = d.orientation === 'horizontal' ? 'x' : 'y';
    const a = P(d.x1, d.y1, W, H),
      b = P(d.x2, d.y2, W, H);
    const near = (p: Pt) => {
      let best: DPoint | null = null;
      let bd = Infinity;
      for (const q of points) {
        const dd = axis === 'x' ? Math.abs(q.hx * pxPerIn - p.x) + 0.05 * Math.abs(q.hy * pxPerIn - p.y) : Math.abs(q.hy * pxPerIn - p.y) + 0.05 * Math.abs(q.hx * pxPerIn - p.x);
        if (dd < bd) {
          bd = dd;
          best = q;
        }
      }
      return bd < M * 0.04 ? best : null;
    };
    const pa = near(a),
      pb = near(b);
    if (!pa || !pb || pa.id === pb.id) return;
    const dim: DDim = {
      id: uid('dd'),
      axis,
      from: pa.id,
      to: pb.id,
      value: parsed.kind === 'length' ? parsed.value! : null,
      raw: text,
      perpHint: (axis === 'x' ? (a.y + b.y) / 2 : (a.x + b.x) / 2) / pxPerIn,
      priority: 20,
    };
    dims.push(dim);
    if (reading) {
      const r = toReading(reading, { kind: 'ddim', id: dim.id });
      dim.readingId = r.id;
      readingsOut.push(r);
    }
  });
  const labels = rec.labels.map((l, i) => {
    const reading = rd(`l${i}`);
    const id = uid('l');
    if (reading) readingsOut.push(toReading(reading, { kind: 'label', id }));
    const lp = P(l.x, l.y, W, H);
    return {
      id,
      text: reading?.text ?? l.text,
      hx: lp.x / pxPerIn,
      hy: lp.y / pxPerIn,
      kind: l.kind,
      leader: l.leaderX !== null && l.leaderY !== null ? { hx: P(l.leaderX!, 0, W, H).x / pxPerIn, hy: P(0, l.leaderY!, W, H).y / pxPerIn } : undefined,
    };
  });
  const detail: Detail2D = { points, prims, dims, labels };
  return {
    id: uid('dw'),
    name: input.name || rec.title || 'Detail',
    kind: input.kind === 'elevation' ? 'elevation' : 'detail',
    sketch: { dataUrl: input.sketch.dataUrl, width: W, height: H, pxPerInch: pxPerIn, originalName: input.sketch.originalName },
    detail,
    readings: readingsOut,
    dismissedFlags: [],
  };
}

export { dot };
