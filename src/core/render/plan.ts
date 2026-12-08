// Floor plan drawing: walls (clean poché or detailed layers), openings, fixtures, cabinets,
// stairs, room tags, notes, site areas and dimension strings. Works with any Painter.
import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping';
import type { Project, Drawing, Pt, Material } from '../types';
import type { PlanDerived, WallGeom, OpeningGeom, FixtureGeom, CabinetGeom, StairGeom } from '../plan';
import { add, sub, mul, norm, dist, lerp, leftNormal, rotatePt, pointInPolygon, bbox, dot } from '../geometry';
import { formatFtIn, formatArea } from '../units';
import { LW, textWidth, type Painter, type Style, type Fill } from './painter';
import { unitCode } from '../rules/cabinets';
import { FIXTURE_LABELS } from '../defaults';

export interface PlanRenderOpts {
  detail: 'clean' | 'detailed';
  mode: 'sheet' | 'editor';
  autoExteriorDims: boolean;
  handDims: 'interior' | 'all' | 'none';
  roomTags: boolean;
  areas: boolean;
  openingTags: boolean;
  wallTags: boolean;
  cabinetCodes: boolean;
  textScale?: number;
}

export const SHEET_OPTS = (detail: 'clean' | 'detailed'): PlanRenderOpts => ({
  detail,
  mode: 'sheet',
  autoExteriorDims: true,
  handDims: 'interior',
  roomTags: true,
  areas: true,
  openingTags: true,
  wallTags: detail === 'detailed',
  cabinetCodes: false,
});

export const EDITOR_OPTS: PlanRenderOpts = {
  detail: 'clean',
  mode: 'editor',
  autoExteriorDims: false,
  handDims: 'all',
  roomTags: true,
  areas: true,
  openingTags: true,
  wallTags: false,
  cabinetCodes: true,
};

const toPoly = (pts: Pt[]): Polygon => [pts.map((p) => [p.x, p.y] as [number, number])];
const fromMP = (mp: MultiPolygon): Pt[][][] => mp.map((poly) => poly.map((ring) => ring.map(([x, y]) => ({ x, y }))));

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

// ----------------------------------------------------------------- wall solids

interface WallSolids {
  full: Pt[][][]; // union of full-height walls minus openings
  low: Pt[][][];
  rects: Map<string, { ext: [number, number]; poly: Pt[] }>;
  mp: MultiPolygon;
}

function wallRect(wg: WallGeom, extA: number, extB: number, off0: number, off1: number): Pt[] {
  const a = sub(wg.a, mul(wg.dir, extA));
  const b = add(wg.b, mul(wg.dir, extB));
  return [add(a, mul(wg.normal, off0)), add(b, mul(wg.normal, off0)), add(b, mul(wg.normal, off1)), add(a, mul(wg.normal, off1))];
}

export function wallSolids(d: PlanDerived): WallSolids {
  const atNode = new Map<string, WallGeom[]>();
  for (const wg of d.walls.values()) {
    for (const n of [wg.wall.a, wg.wall.b]) {
      if (!atNode.has(n)) atNode.set(n, []);
      atNode.get(n)!.push(wg);
    }
  }
  const ext = (wg: WallGeom, node: string) => {
    let m = 0;
    for (const o of atNode.get(node) ?? []) {
      if (o.id === wg.id || o.wall.kind === 'separator') continue;
      const perp = Math.abs(dot(o.dir, wg.dir)) < 0.95;
      if (perp) m = Math.max(m, o.thickness / 2);
    }
    return m;
  };
  const rects = new Map<string, { ext: [number, number]; poly: Pt[] }>();
  const full: Polygon[] = [];
  const low: Polygon[] = [];
  for (const wg of d.walls.values()) {
    if (wg.wall.kind === 'separator' || wg.thickness <= 0) continue;
    const e: [number, number] = [ext(wg, wg.wall.a), ext(wg, wg.wall.b)];
    const poly = wallRect(wg, e[0], e[1], wg.thickness / 2, -wg.thickness / 2);
    rects.set(wg.id, { ext: e, poly });
    (wg.wall.kind === 'low-wall' ? low : full).push(toPoly(poly));
  }
  const holes: Polygon[] = [];
  for (const og of d.openings.values()) {
    const t = og.wall.thickness / 2 + 0.6;
    holes.push(toPoly([add(og.p1, mul(og.wall.normal, t)), add(og.p2, mul(og.wall.normal, t)), add(og.p2, mul(og.wall.normal, -t)), add(og.p1, mul(og.wall.normal, -t))]));
  }
  const unionAll = (ps: Polygon[]): MultiPolygon => (ps.length ? safe(() => polygonClipping.union(ps[0], ...ps.slice(1)), ps.map((p) => p)) : []);
  let mp = unionAll(full);
  if (holes.length) mp = safe(() => polygonClipping.difference(mp, ...holes), mp);
  let lowMp = unionAll(low);
  if (lowMp.length && mp.length) lowMp = safe(() => polygonClipping.difference(lowMp, mp), lowMp);
  if (holes.length && lowMp.length) lowMp = safe(() => polygonClipping.difference(lowMp, ...holes), lowMp);
  return { full: fromMP(mp), low: fromMP(lowMp), rects, mp };
}

/** How far an exterior wall's layer strips run past each end, plus miter half-planes at corners. */
function stripLimits(d: PlanDerived, wg: WallGeom): { extA: number; extB: number; cuts: Polygon[] } {
  const cuts: Polygon[] = [];
  const end = (node: string, nodePt: Pt, away: Pt): number => {
    const others = [...d.walls.values()].filter((o) => o.id !== wg.id && o.wall.kind === 'wall' && (o.wall.a === node || o.wall.b === node));
    if (others.some((o) => Math.abs(dot(o.dir, wg.dir)) > 0.95)) return 0; // continues straight on
    const corner = others.find((o) => o.outsideSign !== 0);
    if (!corner) return 0;
    const oAway = corner.wall.a === node ? corner.dir : mul(corner.dir, -1);
    // keep the side of the bisector that belongs to this wall: dot(p - node, away - oAway) >= 0
    const n = norm(sub(away, oAway));
    const t = { x: -n.y, y: n.x };
    const R = 1e4;
    cuts.push(toPoly([add(nodePt, mul(t, -R)), add(nodePt, mul(t, R)), add(add(nodePt, mul(t, R)), mul(n, R)), add(add(nodePt, mul(t, -R)), mul(n, R))]));
    return corner.thickness;
  };
  const extA = end(wg.wall.a, wg.a, wg.dir);
  const extB = end(wg.wall.b, wg.b, mul(wg.dir, -1));
  return { extA, extB, cuts };
}

const MAT_FILL: Partial<Record<Material, Fill>> = { brick: 'brick', 'stud-insulated': 'insul', concrete: 'concrete', cmu: 'crosshatch', sheathing: 'light' };

// ----------------------------------------------------------------- main entry

export function renderPlan(p: Painter, project: Project, drawing: Drawing, d: PlanDerived, o: PlanRenderOpts) {
  const k = p.k; // model inches per paper inch
  const ts = o.textScale ?? 1;
  const L = (lay: string, s: Style): Style => ({ ...s, layer: lay });

  // site areas (under everything)
  for (const s of drawing.plan!.site) {
    const pts = d.site.get(s.id);
    if (!pts || pts.length < 3) continue;
    const fill: Fill = ({ pool: 'water', patio: 'stone', deck: 'wood', driveway: 'concrete', landscape: 'grass', porch: 'concrete', walk: 'concrete', other: 'none' } as const)[s.kind];
    p.shape([pts], L('A-SITE', { fill, w: s.kind === 'pool' ? LW.medium : LW.light }));
    if (s.kind === 'pool') {
      const inner = pts.map((q) => lerp(q, centroidOf(pts), 0.04));
      p.poly(inner, true, L('A-SITE', { w: LW.fine }));
    }
    if (s.label || s.kind !== 'other') {
      const c = centroidOf(pts);
      p.text(c, (s.label ?? s.kind).toUpperCase(), { size: 0.09 * ts, anchor: 'middle', baseline: 'middle', layer: 'A-ANNO-TEXT' });
    }
  }

  // room floor tint in editor
  if (o.mode === 'editor') for (const r of d.rooms) p.shape([r.clear], { fill: 'white' });

  // cabinets (under walls so wall outline sits on top)
  for (const cg of d.cabinets.values()) drawCabinet(p, cg, o, k, ts);
  for (const fg of d.fixtures.values()) drawFixture(p, fg, d, k, ts);
  for (const sg of d.stairs.values()) drawStair(p, sg, k, ts);

  // walls
  const ws = wallSolids(d);
  if (o.detail === 'detailed') {
    for (const poly of ws.full) p.shape(poly, L('A-WALL', { fill: 'white' }));
    for (const wg of d.walls.values()) {
      if (wg.wall.kind !== 'wall' || wg.outsideSign === 0) continue; // layers on exterior walls only
      const side = wg.outsideSign;
      const strip0 = stripLimits(d, wg);
      let off = wg.thickness / 2;
      for (const layer of wg.type.layers) {
        const o0 = side * off,
          o1 = side * (off - layer.thickness);
        off -= layer.thickness;
        let strip: Polygon = toPoly(wallRect(wg, strip0.extA, strip0.extB, o0, o1));
        for (const hp of strip0.cuts) strip = safe(() => polygonClipping.intersection(strip, hp)[0] ?? strip, strip);
        const clipped = safe(() => fromMP(polygonClipping.intersection(strip, ws.mp)), [] as Pt[][][]);
        const fill = MAT_FILL[layer.material];
        for (const poly of clipped) p.shape(poly, L('A-WALL-PATT', { fill: fill ?? 'none', w: layer.thickness < 0.2 ? 0 : LW.hair }));
      }
    }
    for (const poly of ws.full) p.shape(poly, L('A-WALL', { w: LW.heavy }));
  } else {
    for (const poly of ws.full) p.shape(poly, L('A-WALL', { fill: o.mode === 'editor' ? 'grey' : 'poche', w: LW.heavy }));
  }
  for (const poly of ws.low) p.shape(poly, L('A-WALL', { fill: 'light', w: LW.medium }));
  for (const wg of d.walls.values()) if (wg.wall.kind === 'separator') p.line(wg.a, wg.b, L('A-AREA-IDEN', { w: LW.fine, dash: 'dashed' }));

  // openings
  for (const og of d.openings.values()) drawOpening(p, og, o, k, ts);

  // wall type tags
  if (o.wallTags) {
    const longest = new Map<string, WallGeom>();
    for (const wg of d.walls.values()) {
      if (wg.wall.kind !== 'wall') continue;
      const cur = longest.get(wg.type.id);
      if (!cur || wg.length > cur.length) longest.set(wg.type.id, wg);
    }
    for (const wg of longest.values()) {
      const side = wg.outsideSign === 0 ? 1 : -wg.outsideSign;
      const busy = [...[...d.fixtures.values()].map((f) => f.corners), ...[...d.cabinets.values()].map((c) => c.poly)];
      const cand = [0.5, 0.3, 0.7, 0.2, 0.8, 0.4, 0.6].map((t) => add(lerp(wg.a, wg.b, t), mul(wg.normal, side * (wg.thickness / 2 + 0.3 * k))));
      const at = cand.find((q) => !busy.some((b) => b.length >= 3 && pointInPolygon(q, b)) && ![...d.openings.values()].some((og) => og.wall.id === wg.id && dist(og.center, q) < og.op.width / 2 + 0.4 * k)) ?? cand[0];
      diamondTag(p, at, wg.type.name, k, ts);
    }
  }

  // room tags
  if (o.roomTags)
    for (const r of d.rooms) {
      if (!r.name) continue;
      const at = r.labelAt;
      p.text(at, r.name.toUpperCase(), { size: 0.12 * ts, anchor: 'middle', baseline: 'bottom', weight: 'bold', layer: 'A-AREA-IDEN' });
      const lines: string[] = [];
      if (r.clear.length === 4 && (r.kind !== 'closet' || r.area > 30 * 144)) lines.push(`${formatFtIn(r.width, 2)} x ${formatFtIn(r.depth, 2)}`);
      if (o.areas) lines.push(formatArea(r.area));
      lines.forEach((t, i) => p.text({ x: at.x, y: at.y + (0.06 + i * 0.12) * k * ts }, t, { size: 0.085 * ts, anchor: 'middle', baseline: 'top', layer: 'A-AREA-IDEN' }));
    }

  // notes
  for (const n of drawing.plan!.notes) {
    const g = d.notes.get(n.id);
    if (!g) continue;
    p.text(g.at, n.text.toUpperCase(), { size: 0.085 * ts, anchor: 'middle', baseline: 'middle', layer: 'A-ANNO-TEXT' });
    if (g.leader) {
      const w = textWidth(n.text.toUpperCase(), 0.085 * ts) * k;
      const start = { x: g.at.x + (g.leader.x > g.at.x ? w / 2 + 0.04 * k : -w / 2 - 0.04 * k), y: g.at.y };
      p.line(start, g.leader, L('A-ANNO-TEXT', { w: LW.fine }));
      p.circle(g.leader, 0.025 * k, L('A-ANNO-TEXT', { fill: 'black' }));
    }
  }

  // dimensions
  const inside = (q: Pt) => d.footprints.some((f) => pointInPolygon(q, f));
  if (o.handDims !== 'none')
    for (const dg of d.dims.values()) {
      if (dg.status === 'unattached' || !isFinite(dg.measured)) continue;
      if (o.handDims === 'interior' && (!inside(lerp(dg.p1, dg.p2, 0.5)) || dg.status === 'excluded')) continue;
      const color = o.mode === 'editor' ? (dg.status === 'conflict' ? '#d22' : dg.status === 'unknown' ? '#c70' : dg.status === 'excluded' ? '#999' : '#1857b8') : undefined;
      let text = formatFtIn(dg.measured);
      if (o.mode === 'editor' && dg.status === 'conflict' && dg.dim.value !== null) text = `${formatFtIn(dg.dim.value)} ≠ ${formatFtIn(dg.measured)}`;
      if (dg.status === 'unknown' && o.mode === 'editor') text += ' (est)';
      drawDimLine(p, dg.p1, dg.p2, dg.dim.axis, text, k, ts, color, 0);
    }
  if (o.autoExteriorDims) for (const chain of exteriorDimChains(d, k)) drawChain(p, chain, k, ts);
}

function centroidOf(pts: Pt[]): Pt {
  const b = bbox(pts);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

function diamondTag(p: Painter, at: Pt, label: string, k: number, ts: number) {
  const r = 0.1 * k * ts;
  p.poly([{ x: at.x, y: at.y - r }, { x: at.x + r, y: at.y }, { x: at.x, y: at.y + r }, { x: at.x - r, y: at.y }], true, { w: LW.light, fill: 'white', layer: 'A-ANNO-TEXT' });
  p.text(at, label, { size: 0.09 * ts, anchor: 'middle', baseline: 'middle', layer: 'A-ANNO-TEXT' });
}

// ----------------------------------------------------------------- openings

function drawOpening(p: Painter, og: OpeningGeom, o: PlanRenderOpts, k: number, ts: number) {
  const wg = og.wall;
  const t = wg.thickness;
  const n = wg.normal;
  const dir = wg.dir;
  const op = og.op;
  const lay = op.kind === 'window' ? 'A-GLAZ' : 'A-DOOR';
  const S = (w: number, extra: Partial<Style> = {}): Style => ({ w, layer: lay, ...extra });
  const face = (q: Pt, s: number) => add(q, mul(n, (s * t) / 2));
  // jamb lines
  p.line(face(og.p1, 1), face(og.p1, -1), S(LW.medium, { layer: 'A-WALL' }));
  p.line(face(og.p2, 1), face(og.p2, -1), S(LW.medium, { layer: 'A-WALL' }));

  if (op.kind === 'window') {
    p.line(face(og.p1, 1), face(og.p2, 1), S(LW.fine));
    p.line(face(og.p1, -1), face(og.p2, -1), S(LW.fine));
    const g = Math.min(0.75, t / 6);
    p.line(add(og.p1, mul(n, g)), add(og.p2, mul(n, g)), S(LW.light));
    p.line(add(og.p1, mul(n, -g)), add(og.p2, mul(n, -g)), S(LW.light));
    if (op.style === 'casement' || op.style === 'awning') p.line(og.center, add(og.center, mul(n, g)), S(LW.fine));
    if (wg.outsideSign !== 0) {
      const s = wg.outsideSign;
      const sill = 1.5;
      p.poly([face(sub(og.p1, mul(dir, 1)), s), add(face(sub(og.p1, mul(dir, 1)), s), mul(n, s * sill)), add(face(add(og.p2, mul(dir, 1)), s), mul(n, s * sill)), face(add(og.p2, mul(dir, 1)), s)], false, S(LW.fine));
    }
    if (o.openingTags) {
      const s = wg.outsideSign || 1;
      const at = add(og.center, mul(n, s * (t / 2 + 0.28 * k * ts)));
      hexTag(p, at, op.mark, k, ts);
    }
    return;
  }

  const s = op.swing;
  const hingeP = op.hinge === 'a' ? og.p1 : og.p2;
  const otherP = op.hinge === 'a' ? og.p2 : og.p1;
  const W = op.width;
  const leaf = (h: Pt, other: Pt, width: number) => {
    const H = face(h, s);
    const E = add(H, mul(n, s * width));
    const J = add(face(other, s), mul(sub(h, other), 0));
    const Jp = add(H, mul(norm(sub(J, H)), width));
    p.poly([H, E, add(E, mul(norm(sub(other, h)), 1.375)), add(H, mul(norm(sub(other, h)), 1.375))], true, S(LW.light, { fill: 'white' }));
    const a0 = Math.atan2(E.y - H.y, E.x - H.x);
    let a1 = Math.atan2(Jp.y - H.y, Jp.x - H.x);
    let da = a1 - a0;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    a1 = a0 + da;
    p.arc(H, width, a0, a1, S(LW.fine));
  };
  switch (op.style) {
    case 'swing':
      leaf(hingeP, otherP, W);
      break;
    case 'double': {
      const mid = lerp(og.p1, og.p2, 0.5);
      leaf(og.p1, mid, W / 2);
      leaf(og.p2, mid, W / 2);
      break;
    }
    case 'pocket': {
      const into = norm(sub(hingeP, otherP)); // pocket direction (into the wall beyond the hinge jamb)
      const pa = add(hingeP, mul(into, W)),
        pb = hingeP;
      p.poly([add(pa, mul(n, 0.9)), add(pb, mul(n, 0.9)), add(pb, mul(n, -0.9)), add(pa, mul(n, -0.9))], true, S(LW.fine, { dash: 'hidden' }));
      const pc = add(hingeP, mul(into, -W * 0.45));
      p.poly([add(pb, mul(n, 0.7)), add(pc, mul(n, 0.7)), add(pc, mul(n, -0.7)), add(pb, mul(n, -0.7))], true, S(LW.light, { fill: 'white' }));
      p.poly([add(pa, mul(n, 0.7)), add(pa, mul(n, -0.7)), add(pa, mul(into, -W * 0.55)), add(pa, mul(into, -W * 0.55))], false, S(LW.fine, { dash: 'hidden' }));
      break;
    }
    case 'bifold': {
      const fold = (j: Pt, other: Pt, w: number) => {
        const along = norm(sub(other, j));
        const a = face(j, s);
        const m = add(add(a, mul(along, w / 2)), mul(n, s * w * 0.45));
        const b = add(a, mul(along, w));
        p.poly([a, m, b], false, S(LW.light));
      };
      const mid = lerp(og.p1, og.p2, 0.5);
      fold(og.p1, mid, W / 2);
      fold(og.p2, mid, W / 2);
      break;
    }
    case 'sliding': {
      const half = W * 0.55;
      const r = (from: Pt, along: Pt, off: number) => {
        const a = add(from, mul(n, off)),
          b = add(a, mul(along, half));
        p.poly([add(a, mul(n, 0.75)), add(b, mul(n, 0.75)), add(b, mul(n, -0.75)), add(a, mul(n, -0.75))], true, S(LW.light, { fill: 'white' }));
      };
      r(og.p1, dir, 0.9);
      r(og.p2, mul(dir, -1), -0.9);
      break;
    }
    case 'barn': {
      const off = s * (t / 2 + 1.25);
      const a = add(sub(og.p1, mul(dir, 2)), mul(n, off)),
        b = add(add(og.p2, mul(dir, 2)), mul(n, off));
      p.poly([add(a, mul(n, 0.75)), add(b, mul(n, 0.75)), add(b, mul(n, -0.75)), add(a, mul(n, -0.75))], true, S(LW.light, { fill: 'white' }));
      p.line(add(b, mul(dir, 2)), add(b, mul(dir, W)), S(LW.fine, { dash: 'hidden' }));
      break;
    }
    case 'garage':
      p.line(og.p1, og.p2, S(LW.light, { dash: 'hidden' }));
      p.line(face(og.p1, -(wg.outsideSign || 1)), face(og.p2, -(wg.outsideSign || 1)), S(LW.fine, { dash: 'hidden' }));
      break;
    case 'cased-opening':
    default:
      p.line(face(og.p1, 1), face(og.p2, 1), S(LW.fine, { dash: 'hidden' }));
      p.line(face(og.p1, -1), face(og.p2, -1), S(LW.fine, { dash: 'hidden' }));
  }
  if (o.openingTags && op.style !== 'cased-opening') {
    const side = op.style === 'swing' || op.style === 'double' ? -s : s;
    const at = add(og.center, mul(n, side * (t / 2 + 0.2 * k * ts)));
    circleTag(p, at, op.mark, k, ts);
  }
}

function circleTag(p: Painter, at: Pt, label: string, k: number, ts: number) {
  const w = Math.max(0.16, textWidth(label, 0.075 * ts) + 0.06) * k * ts;
  const h = 0.13 * k * ts;
  p.poly([{ x: at.x - w / 2, y: at.y - h / 2 }, { x: at.x + w / 2, y: at.y - h / 2 }, { x: at.x + w / 2, y: at.y + h / 2 }, { x: at.x - w / 2, y: at.y + h / 2 }], true, { w: LW.fine, fill: 'white', layer: 'A-ANNO-TEXT' });
  p.text(at, label, { size: 0.075 * ts, anchor: 'middle', baseline: 'middle', layer: 'A-ANNO-TEXT' });
}

function hexTag(p: Painter, at: Pt, label: string, k: number, ts: number) {
  const r = 0.085 * k * ts;
  const pts: Pt[] = [];
  for (let i = 0; i < 6; i++) pts.push({ x: at.x + r * Math.cos((i * Math.PI) / 3), y: at.y + r * Math.sin((i * Math.PI) / 3) });
  p.poly(pts, true, { w: LW.fine, fill: 'white', layer: 'A-ANNO-TEXT' });
  p.text(at, label, { size: 0.075 * ts, anchor: 'middle', baseline: 'middle', layer: 'A-ANNO-TEXT' });
}

// ----------------------------------------------------------------- fixtures

function drawFixture(p: Painter, fg: FixtureGeom, d: PlanDerived, k: number, ts: number) {
  const { w, d: dep } = fg;
  const rot = fg.rotation;
  const c = fg.center;
  const T = (x: number, y: number): Pt => add(c, rotatePt({ x, y }, rot));
  const R = (x0: number, y0: number, x1: number, y1: number): Pt[] => [T(x0, y0), T(x1, y0), T(x1, y1), T(x0, y1)];
  const swap = Math.round(rot / 90) % 2 !== 0;
  const E = (x: number, y: number, rx: number, ry: number, s: Style) => (swap ? p.ellipse(T(x, y), ry, rx, s) : p.ellipse(T(x, y), rx, ry, s));
  const lay = ['range', 'cooktop', 'oven', 'refrigerator', 'dishwasher', 'microwave', 'washer', 'dryer', 'water-heater', 'furnace'].includes(fg.fx.kind) ? 'A-EQPM' : ['bed', 'nightstand', 'sofa', 'chair', 'table', 'desk', 'dresser', 'bench'].includes(fg.fx.kind) ? 'A-FURN' : 'P-FIXT';
  const s1: Style = { w: LW.light, layer: lay, fill: 'white' };
  const s2: Style = { w: LW.fine, layer: lay };
  const hw = w / 2,
    hd = dep / 2;
  const label = (txt: string, y = 0) => p.text(T(0, y), txt, { size: 0.06 * ts, anchor: 'middle', baseline: 'middle', layer: lay });
  const inCabinet = [...d.cabinets.values()].some((cg) => pointInPolygon(c, cg.poly));
  switch (fg.fx.kind) {
    case 'toilet':
      p.poly(R(-hw + 1, -hd, hw - 1, -hd + 8), true, s1);
      E(0, 4, hw - 2.5, hd - 10, s1);
      break;
    case 'sink':
    case 'vanity':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      E(0, 1, Math.min(8, hw - 3), Math.min(6.5, hd - 3), s2);
      break;
    case 'double-vanity':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      E(-w / 4, 1, Math.min(8, w / 4 - 3), Math.min(6.5, hd - 3), s2);
      E(w / 4, 1, Math.min(8, w / 4 - 3), Math.min(6.5, hd - 3), s2);
      break;
    case 'kitchen-sink':
      if (!inCabinet) p.poly(R(-hw, -hd, hw, hd), true, s1);
      p.poly(R(-hw + 2, -hd + 3, -1, hd - 3), true, s2);
      p.poly(R(1, -hd + 3, hw - 2, hd - 3), true, s2);
      break;
    case 'tub':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      p.poly(R(-hw + 3, -hd + 3, hw - 3, hd - 3), true, s2);
      p.circle(T(hw - 8, 0), 1, s2);
      break;
    case 'freestanding-tub':
      E(0, 0, hw, hd, s1);
      E(0, 0, hw - 3, hd - 3, s2);
      break;
    case 'shower':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      p.line(T(-hw, -hd), T(hw, hd), s2);
      p.line(T(hw, -hd), T(-hw, hd), s2);
      p.circle(T(0, 0), 1.5, s2);
      break;
    case 'range':
    case 'cooktop':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      for (const [x, y] of [
        [-w / 4, -dep / 4],
        [w / 4, -dep / 4],
        [-w / 4, dep / 4],
        [w / 4, dep / 4],
      ])
        p.circle(T(x, y), Math.min(w, dep) / 7, s2);
      break;
    case 'refrigerator':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      p.line(T(-hw, hd - 2), T(hw, hd - 2), s2);
      label('REF');
      break;
    case 'dishwasher':
      p.poly(R(-hw, -hd, hw, hd), true, { ...s1, fill: inCabinet ? 'none' : 'white' });
      label('DW');
      break;
    case 'oven':
    case 'microwave':
    case 'furnace':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      label(FIXTURE_LABELS[fg.fx.kind].toUpperCase().slice(0, 4));
      break;
    case 'washer':
    case 'dryer':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      E(0, 1, Math.min(hw, hd) - 3, Math.min(hw, hd) - 3, s2);
      label(fg.fx.kind === 'washer' ? 'W' : 'D');
      break;
    case 'water-heater':
      p.circle(c, Math.min(w, dep) / 2, s1);
      label('WH');
      break;
    case 'fireplace':
      p.poly(R(-hw, -hd, hw, hd), true, { ...s1, fill: 'brick' });
      p.poly(R(-hw + 6, -hd + 4, hw - 6, hd), true, { ...s1, fill: 'white' });
      p.poly(R(-hw - 6, hd, hw + 6, hd + 18), true, s2);
      break;
    case 'island':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      p.poly(R(-hw + 1.5, -hd + 1.5, hw - 1.5, hd - 1.5), true, s2);
      break;
    case 'bed':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      p.poly(R(-hw + 3, -hd + 3, -2, -hd + 13), true, s2);
      p.poly(R(2, -hd + 3, hw - 3, -hd + 13), true, s2);
      p.line(T(-hw, -hd + 18), T(hw, -hd + 18), s2);
      break;
    case 'sofa':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      p.poly(R(-hw + 6, -hd + 8, hw - 6, hd), true, s2);
      break;
    case 'table':
      if (Math.abs(w - dep) < 4) p.circle(c, w / 2, s1);
      else p.poly(R(-hw, -hd, hw, hd), true, s1);
      break;
    case 'shelving':
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      for (let x = -hw + 12; x < hw; x += 12) p.line(T(x, -hd), T(x, hd), s2);
      break;
    case 'closet-rod':
      p.line(T(-hw, -hd + 2), T(hw, -hd + 2), s2);
      p.line(T(-hw, 0), T(hw, 0), { ...s2, dash: 'center' });
      break;
    case 'column':
      p.poly(R(-hw, -hd, hw, hd), true, { ...s1, fill: 'poche' });
      break;
    default:
      p.poly(R(-hw, -hd, hw, hd), true, s1);
      if (fg.fx.label || fg.fx.kind !== 'generic') label((fg.fx.label ?? FIXTURE_LABELS[fg.fx.kind]).toUpperCase());
  }
  void k;
}

// ----------------------------------------------------------------- cabinets

function drawCabinet(p: Painter, cg: CabinetGeom, o: PlanRenderOpts, k: number, ts: number) {
  if (cg.poly.length < 3 || cg.length < 1) return;
  const tier = cg.run.tier;
  const lay = 'A-FLOR-CASE';
  if (tier === 'upper') {
    p.poly(cg.poly, true, { w: LW.fine, dash: 'hidden', layer: lay });
    return;
  }
  p.poly(cg.poly, true, { w: LW.light, fill: 'white', layer: lay });
  const front = (t: number) => add(cg.a, add(mul(cg.dir, t), mul(cg.out, cg.depth)));
  const back = (t: number) => add(cg.a, mul(cg.dir, t));
  if (tier === 'base' || tier === 'vanity' || tier === 'island') {
    // counter edge (1" overhang shown as the outline) and unit splits as hidden lines under the counter
    let t = 0;
    for (let i = 0; i < cg.units.length; i++) {
      t += cg.units[i].width;
      if (i < cg.units.length - 1) p.line(add(back(t), mul(cg.out, cg.depth - 2)), front(t), { w: LW.hair, layer: lay });
    }
  }
  if (tier === 'tall') {
    let t = 0;
    for (const u of cg.units) {
      p.line(back(t), add(front(t + u.width), mul(cg.out, 0)), { w: LW.fine, layer: lay });
      p.line(back(t + u.width), front(t), { w: LW.fine, layer: lay });
      t += u.width;
      p.line(back(t), front(t), { w: LW.fine, layer: lay });
    }
  }
  if (tier === 'built-in') {
    let t = 0;
    for (const u of cg.units) {
      t += u.width;
      p.line(back(t), front(t), { w: LW.fine, layer: lay });
    }
    if (cg.run.label) p.text(lerp(back(cg.length / 2), front(cg.length / 2), 0.5), cg.run.label.toUpperCase(), { size: 0.06 * ts, anchor: 'middle', baseline: 'middle', layer: lay, rotate: Math.abs(cg.dir.y) > 0.7 ? -90 : 0 });
  }
  if (o.cabinetCodes && tier !== 'built-in') {
    let t = 0;
    for (const u of cg.units) {
      const code = unitCode(u, tier);
      const at = lerp(back(t + u.width / 2), front(t + u.width / 2), 0.55);
      t += u.width;
      if (!code || u.width < 9) continue;
      p.text(at, code, { size: 0.05 * ts, anchor: 'middle', baseline: 'middle', color: '#555', layer: lay, rotate: Math.abs(cg.dir.y) > 0.7 ? -90 : 0 });
    }
  }
  void k;
}

// ----------------------------------------------------------------- stairs

function drawStair(p: Painter, sg: StairGeom, k: number, ts: number) {
  const { x1, y1, x2, y2 } = sg.rect;
  const lay = 'A-FLOR-STRS';
  p.poly([{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }], true, { w: LW.light, fill: 'white', layer: lay });
  const dir = sg.st.dir;
  const vertical = dir === 'up' || dir === 'down';
  const len = vertical ? y2 - y1 : x2 - x1;
  // travel start (bottom of the flight) and unit travel vector
  // a DN stair is walked from the top of the flight (this floor) downward
  const eff = sg.st.goesDown ? ({ up: 'down', down: 'up', left: 'right', right: 'left' } as const)[dir] : dir;
  const start: Pt = eff === 'up' ? { x: (x1 + x2) / 2, y: y2 } : eff === 'down' ? { x: (x1 + x2) / 2, y: y1 } : eff === 'left' ? { x: x2, y: (y1 + y2) / 2 } : { x: x1, y: (y1 + y2) / 2 };
  const tv: Pt = eff === 'up' ? { x: 0, y: -1 } : eff === 'down' ? { x: 0, y: 1 } : eff === 'left' ? { x: -1, y: 0 } : { x: 1, y: 0 };
  const calc = sg.calc;
  const breakAt = sg.st.goesDown ? len + 1 : Math.min(len * 0.6, calc.treadDepth * Math.ceil(calc.treads * 0.6));
  for (let i = 1; i <= calc.treads; i++) {
    const s = i * calc.treadDepth;
    if (s >= len - 0.5) break;
    const c = add(start, mul(tv, s));
    const a = vertical ? { x: x1, y: c.y } : { x: c.x, y: y1 };
    const b = vertical ? { x: x2, y: c.y } : { x: c.x, y: y2 };
    p.line(a, b, { w: LW.fine, layer: lay, dash: s > breakAt ? 'hidden' : undefined });
  }
  if (!sg.st.goesDown && breakAt < len) {
    const c = add(start, mul(tv, breakAt));
    const w = vertical ? x2 - x1 : y2 - y1;
    const perp = vertical ? { x: 1, y: 0 } : { x: 0, y: 1 };
    const a0 = vertical ? { x: x1, y: c.y + 6 } : { x: c.x + 6, y: y1 };
    const a1 = add(add(a0, mul(perp, w)), mul(tv, 12));
    p.line(a0, a1, { w: LW.light, layer: lay });
  }
  const end = add(start, mul(tv, Math.min(len - 6, calc.totalRun || len - 6)));
  const s0 = add(start, mul(tv, 6));
  p.line(s0, end, { w: LW.fine, layer: lay });
  p.circle(s0, 0.025 * k, { fill: 'black', layer: lay });
  const ah = 0.07 * k;
  const nv = leftNormal(tv);
  p.poly([add(end, add(mul(tv, -ah), mul(nv, ah * 0.5))), end, add(end, add(mul(tv, -ah), mul(nv, -ah * 0.5)))], false, { w: LW.fine, layer: lay });
  const lbl = `${sg.st.goesDown ? 'DN' : 'UP'} ${calc.risers}R`;
  const at = add(s0, add(mul(tv, 0.12 * k), mul(nv, 0.12 * k)));
  p.text(at, lbl, { size: 0.075 * ts, anchor: 'middle', baseline: 'middle', layer: lay, rotate: vertical ? -90 : 0 });
}

// ----------------------------------------------------------------- dimensions

export function drawDimLine(p: Painter, p1: Pt, p2: Pt, axis: 'x' | 'y', text: string, k: number, ts: number, color?: string, extFrom?: number, extFrom2?: number) {
  const s: Style = { w: LW.fine, color, layer: 'A-ANNO-DIMS' };
  const tick = 0.045 * k;
  p.line(p1, p2, s);
  // extension lines
  const ext = 0.06 * k;
  for (const [q, from] of [
    [p1, extFrom],
    [p2, extFrom2 ?? extFrom],
  ] as const) {
    if (axis === 'x') {
      const y0 = from !== undefined && from !== 0 ? from : q.y - ext;
      p.line({ x: q.x, y: y0 }, { x: q.x, y: q.y + (y0 < q.y ? ext : -ext) }, s);
    } else {
      const x0 = from !== undefined && from !== 0 ? from : q.x - ext;
      p.line({ x: x0, y: q.y }, { x: q.x + (x0 < q.x ? ext : -ext), y: q.y }, s);
    }
    p.line({ x: q.x - tick, y: q.y + tick }, { x: q.x + tick, y: q.y - tick }, { ...s, w: LW.medium });
  }
  const m = lerp(p1, p2, 0.5);
  const span = dist(p1, p2);
  const size = 0.085 * ts;
  const tw = textWidth(text, size) * k;
  const off = 0.04 * k;
  let at: Pt;
  if (tw + 0.1 * k < span) at = axis === 'x' ? { x: m.x, y: m.y - off } : { x: m.x - off, y: m.y };
  else at = axis === 'x' ? { x: p2.x + tw / 2 + 0.08 * k, y: m.y - off } : { x: m.x - off, y: p2.y + tw / 2 + 0.08 * k };
  p.text(at, text, { size, anchor: 'middle', baseline: 'bottom', rotate: axis === 'y' ? -90 : 0, color, layer: 'A-ANNO-DIMS' });
}

export interface DimChain {
  axis: 'x' | 'y';
  positions: number[];
  line: number; // perpendicular coordinate of the dimension line
  from: number[]; // where each extension line starts (perpendicular coord)
}

/** Three-tier exterior dimension strings (openings, building jogs, overall) on all four sides. */
export function exteriorDimChains(d: PlanDerived, k: number): DimChain[] {
  const fps = d.footprints.filter((f) => f.length >= 3);
  if (!fps.length) return [];
  const all = fps.flat();
  const bb = bbox(all);
  const out: DimChain[] = [];
  const sides: { side: 'top' | 'bottom' | 'left' | 'right'; axis: 'x' | 'y'; normal: Pt }[] = [
    { side: 'top', axis: 'x', normal: { x: 0, y: -1 } },
    { side: 'bottom', axis: 'x', normal: { x: 0, y: 1 } },
    { side: 'left', axis: 'y', normal: { x: -1, y: 0 } },
    { side: 'right', axis: 'y', normal: { x: 1, y: 0 } },
  ];
  const insideAny = (q: Pt) => fps.some((f) => pointInPolygon(q, f));
  const uniq = (vs: number[]) => {
    const s = [...vs].sort((a, b) => a - b);
    const r: number[] = [];
    for (const v of s) if (!r.length || v - r[r.length - 1] > 0.75) r.push(v);
    return r;
  };
  for (const sd of sides) {
    const jog: number[] = [];
    for (const f of fps)
      for (let i = 0; i < f.length; i++) {
        const a = f[i],
          b = f[(i + 1) % f.length];
        const e = sub(b, a);
        if (dist(a, b) < 1) continue;
        const dirN = norm(e);
        if (Math.abs(dot(dirN, sd.normal)) > 0.05) continue; // must be parallel to the side
        const m = lerp(a, b, 0.5);
        if (insideAny(add(m, mul(sd.normal, 1))) || !insideAny(add(m, mul(sd.normal, -1)))) continue;
        jog.push(sd.axis === 'x' ? a.x : a.y, sd.axis === 'x' ? b.x : b.y);
      }
    const tier2 = uniq(jog);
    if (tier2.length < 2) continue;
    const ops: number[] = [];
    for (const og of d.openings.values()) {
      const wg = og.wall;
      if (!wg.exterior || wg.outsideSign === 0) continue;
      const on = mul(wg.normal, wg.outsideSign);
      if (dot(on, sd.normal) < 0.9) continue;
      ops.push(sd.axis === 'x' ? og.center.x : og.center.y);
    }
    const tier1 = uniq([...tier2, ...ops]);
    const tier3 = [tier2[0], tier2[tier2.length - 1]];
    const edge = sd.side === 'top' ? bb.minY : sd.side === 'bottom' ? bb.maxY : sd.side === 'left' ? bb.minX : bb.maxX;
    const sgn = sd.side === 'top' || sd.side === 'left' ? -1 : 1;
    const faceAt = (v: number) => {
      // outermost footprint point along the side direction at this position
      let best = sgn < 0 ? Infinity : -Infinity;
      for (const f of fps)
        for (let i = 0; i < f.length; i++) {
          const a = f[i],
            b = f[(i + 1) % f.length];
          const [u0, u1, w0, w1] = sd.axis === 'x' ? [a.x, b.x, a.y, b.y] : [a.y, b.y, a.x, b.x];
          if (Math.min(u0, u1) - 0.5 > v || Math.max(u0, u1) + 0.5 < v) continue;
          const t = Math.abs(u1 - u0) < 1e-6 ? 0 : (v - u0) / (u1 - u0);
          const w = w0 + (w1 - w0) * Math.max(0, Math.min(1, t));
          best = sgn < 0 ? Math.min(best, w) : Math.max(best, w);
        }
      return (isFinite(best) ? best : edge) + sgn * 0.08 * k;
    };
    const tiers = [tier1.length > tier2.length ? tier1 : null, tier2.length > 2 ? tier2 : null, tier3];
    let lvl = 0;
    for (const t of tiers) {
      if (!t) {
        continue;
      }
      lvl++;
      const line = edge + sgn * (0.35 + 0.32 * lvl) * k;
      out.push({ axis: sd.axis, positions: t, line, from: t.map(faceAt) });
    }
  }
  return out;
}

function drawChain(p: Painter, c: DimChain, k: number, ts: number) {
  for (let i = 0; i < c.positions.length - 1; i++) {
    const a = c.positions[i],
      b = c.positions[i + 1];
    const p1 = c.axis === 'x' ? { x: a, y: c.line } : { x: c.line, y: a };
    const p2 = c.axis === 'x' ? { x: b, y: c.line } : { x: c.line, y: b };
    drawDimLine(p, p1, p2, c.axis, formatFtIn(b - a), k, ts, undefined, c.from[i], c.from[i + 1]);
  }
}

/** Model-space extents of a rendered plan, including exterior dimension strings. */
export function planExtents(d: PlanDerived, k: number, withDims: boolean) {
  const pts: Pt[] = [...d.footprints.flat(), ...[...d.nodes.values()], ...[...d.site.values()].flat()];
  for (const f of d.fixtures.values()) pts.push(...f.corners);
  for (const n of d.notes.values()) pts.push(n.at);
  for (const dg of d.dims.values()) if (isFinite(dg.measured) && dg.status !== 'unattached') pts.push(dg.p1, dg.p2);
  if (!pts.length) pts.push({ x: 0, y: 0 }, { x: 120, y: 120 });
  const b = bbox(pts);
  if (withDims) {
    const m = 1.45 * k;
    return { minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m, w: b.w + 2 * m, h: b.h + 2 * m };
  }
  const m = 0.3 * k;
  return { minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m, w: b.w + 2 * m, h: b.h + 2 * m };
}
