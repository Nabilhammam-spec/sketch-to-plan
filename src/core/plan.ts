// Plan solver: turns the stored plan (topology + hints + dimensions) into exact geometry.
import type {
  Plan,
  Project,
  Drawing,
  Pt,
  Wall,
  WallType,
  Dimension,
  DimRef,
  Flag,
  Opening,
  Fixture,
  CabinetRun,
  Stair,
  CabinetUnit,
} from './types';
import { solveAxis, type AxisConstraint, type AxisVar } from './solver';
import {
  AxisMap,
  PlanMap,
  add,
  sub,
  mul,
  norm,
  len,
  dist,
  leftNormal,
  dot,
  polygonArea,
  pointInPolygon,
  insetPolygon,
  labelPoint,
  bbox,
  rotatePt,
  projectT,
  lerp,
} from './geometry';
import { defaultExteriorTypeId, wallThickness, classifyRoom, CODE } from './defaults';
import { formatFtIn } from './units';
import { layoutRun } from './rules/cabinets';
import { computeStair, type StairCalc } from './rules/stairs';
import { codeChecks } from './rules/codecheck';

export interface WallGeom {
  id: string;
  wall: Wall;
  a: Pt;
  b: Pt;
  dir: Pt;
  normal: Pt; // visual left normal of a->b
  length: number;
  thickness: number;
  type: WallType;
  exterior: boolean;
  outsideSign: 1 | -1 | 0; // which normal side is outdoors (exterior walls)
  orient: 'h' | 'v' | 'a';
}

export interface OpeningGeom {
  id: string;
  op: Opening;
  wall: WallGeom;
  offset: number; // centre from node a
  center: Pt;
  p1: Pt; // start of opening along wall (toward a)
  p2: Pt; // end (toward b)
  roomName: string;
}

export interface RoomGeom {
  id: string;
  name: string;
  labelIds: string[];
  walls: string[]; // wall ids around the room, one per polygon edge
  poly: Pt[]; // centreline polygon
  clear: Pt[]; // finish-face polygon
  area: number; // sq in (clear)
  labelAt: Pt;
  width: number; // clear bbox
  depth: number;
  kind: ReturnType<typeof classifyRoom>;
  ceilingHeight: number;
  windows: string[];
  doors: string[];
}

export interface FixtureGeom {
  id: string;
  fx: Fixture;
  center: Pt;
  rotation: number;
  w: number;
  d: number;
  corners: Pt[];
}

export interface CabinetGeom {
  id: string;
  run: CabinetRun;
  a: Pt;
  b: Pt;
  dir: Pt;
  out: Pt; // direction from back toward front
  length: number;
  depth: number;
  units: CabinetUnit[];
  poly: Pt[];
  wallId?: string;
}

export interface StairGeom {
  id: string;
  st: Stair;
  rect: { x1: number; y1: number; x2: number; y2: number };
  calc: StairCalc;
}

export interface DimGeom {
  id: string;
  dim: Dimension;
  p1: Pt; // measured points projected onto the dimension line
  p2: Pt;
  measured: number;
  status: 'ok' | 'conflict' | 'unknown' | 'unattached' | 'excluded';
}

export interface PlanDerived {
  nodes: Map<string, Pt>;
  walls: Map<string, WallGeom>;
  openings: Map<string, OpeningGeom>;
  rooms: RoomGeom[];
  footprints: Pt[][]; // outer finish outline(s)
  outerFaces: Pt[][]; // centreline outer boundaries
  map: PlanMap;
  fixtures: Map<string, FixtureGeom>;
  cabinets: Map<string, CabinetGeom>;
  stairs: Map<string, StairGeom>;
  dims: Map<string, DimGeom>;
  notes: Map<string, { at: Pt; leader?: Pt }>;
  site: Map<string, Pt[]>;
  flags: Flag[];
  estimatedWalls: Set<string>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number; w: number; h: number };
  ceilingHeight: number;
  floorToFloor: number;
}

// ---------------------------------------------------------------- helpers

class UF {
  p = new Map<string, string>();
  find(x: string): string {
    if (!this.p.has(x)) this.p.set(x, x);
    const q = this.p.get(x)!;
    if (q === x) return x;
    const r = this.find(q);
    this.p.set(x, r);
    return r;
  }
  union(a: string, b: string) {
    const ra = this.find(a),
      rb = this.find(b);
    if (ra !== rb) this.p.set(rb < ra ? ra : rb, rb < ra ? rb : ra);
  }
}

export function wallOrientHint(plan: Plan, w: Wall): 'h' | 'v' | 'a' {
  const a = plan.nodes.find((n) => n.id === w.a)!;
  const b = plan.nodes.find((n) => n.id === w.b)!;
  if (!a || !b) return 'a';
  const dx = Math.abs(b.hx - a.hx),
    dy = Math.abs(b.hy - a.hy);
  if (dy < 0.5 && dx > dy) return 'h';
  if (dx < 0.5 && dy > dx) return 'v';
  return 'a';
}

interface HalfEdge {
  from: string;
  to: string;
  wallId: string;
  used: boolean;
}

/** Planar faces of the wall graph. Returns faces with vertex ids and the wall id of each edge. */
export function planarFaces(
  nodes: Map<string, Pt>,
  walls: { id: string; a: string; b: string }[]
): { verts: string[]; edges: string[]; area: number }[] {
  const out = new Map<string, HalfEdge[]>();
  const all: HalfEdge[] = [];
  for (const w of walls) {
    if (!nodes.has(w.a) || !nodes.has(w.b) || w.a === w.b) continue;
    const e1: HalfEdge = { from: w.a, to: w.b, wallId: w.id, used: false };
    const e2: HalfEdge = { from: w.b, to: w.a, wallId: w.id, used: false };
    for (const e of [e1, e2]) {
      if (!out.has(e.from)) out.set(e.from, []);
      out.get(e.from)!.push(e);
      all.push(e);
    }
  }
  const ang = (e: HalfEdge) => {
    const p = nodes.get(e.from)!,
      q = nodes.get(e.to)!;
    return Math.atan2(q.y - p.y, q.x - p.x);
  };
  for (const [, list] of out) list.sort((a, b) => ang(a) - ang(b));
  const faces: { verts: string[]; edges: string[]; area: number }[] = [];
  for (const start of all) {
    if (start.used) continue;
    const verts: string[] = [];
    const edges: string[] = [];
    let e = start;
    let guard = 0;
    while (!e.used && guard++ < 10000) {
      e.used = true;
      verts.push(e.from);
      edges.push(e.wallId);
      const list = out.get(e.to)!;
      // twin index, then take the previous edge in angular order (turn right / clockwise)
      const twinIdx = list.findIndex((x) => x.to === e.from && x.wallId === e.wallId);
      const next = list[(twinIdx - 1 + list.length) % list.length];
      e = next;
    }
    const pts = verts.map((v) => nodes.get(v)!);
    faces.push({ verts, edges, area: polygonArea(pts) });
  }
  return faces;
}

function effectiveType(project: Project, w: Wall, exterior: boolean): WallType {
  const types = project.wallTypes;
  if (w.typeLocked) {
    const t = types.find((t) => t.id === w.typeId);
    if (t) return t;
  }
  const is6 = !!w.label && /2\s*x\s*6/i.test(w.label);
  let id: string;
  if (exterior) {
    const s = { ...project.settings, exteriorStud: is6 ? ('2x6' as const) : project.settings.exteriorStud };
    if (w.label && /brick/i.test(w.label)) s.exteriorFinish = 'brick';
    if (w.label && /siding/i.test(w.label)) s.exteriorFinish = 'siding';
    id = defaultExteriorTypeId(s);
  } else id = is6 ? 'INT-6' : 'INT-4';
  return types.find((t) => t.id === id) ?? types.find((t) => t.id === w.typeId) ?? types[0];
}

// ---------------------------------------------------------------- main solve

export function solvePlan(project: Project, drawing: Drawing, levelBelowHeights?: { floorToFloor: number }): PlanDerived {
  const plan = drawing.plan!;
  const tol = project.settings.dimTolerance;
  const flags: Flag[] = [];
  const did = drawing.id;
  const nodeById = new Map(plan.nodes.map((n) => [n.id, n]));
  const walls = plan.walls.filter((w) => nodeById.has(w.a) && nodeById.has(w.b) && w.a !== w.b);

  // 1. axis groups from orthogonal walls
  const ux = new UF(),
    uy = new UF();
  for (const n of plan.nodes) {
    ux.find(n.id);
    uy.find(n.id);
  }
  const orient = new Map<string, 'h' | 'v' | 'a'>();
  for (const w of walls) {
    const o = wallOrientHint(plan, w);
    orient.set(w.id, o);
    if (o === 'v') ux.union(w.a, w.b);
    if (o === 'h') uy.union(w.a, w.b);
  }

  // 2. topology on hint coordinates -> exterior walls -> types/thickness
  const hintPts = new Map(plan.nodes.map((n) => [n.id, { x: n.hx, y: n.hy }]));
  const faceWalls = walls.filter((w) => w.kind !== 'low-wall');
  const hFaces = planarFaces(hintPts, faceWalls);
  const outerWallIds = new Set<string>();
  for (const f of hFaces) if (f.area < 0) for (const e of f.edges) outerWallIds.add(e);
  const exteriorOf = new Map<string, boolean>();
  const typeOf = new Map<string, WallType>();
  for (const w of walls) {
    const ext = w.exteriorLocked ? w.exterior : w.kind === 'wall' && outerWallIds.has(w.id);
    exteriorOf.set(w.id, ext);
    typeOf.set(w.id, effectiveType(project, w, ext));
  }
  const thick = (wid: string) => (plan.walls.find((w) => w.id === wid)?.kind === 'separator' ? 0 : wallThickness(typeOf.get(wid)));

  // 3. dimensions -> constraints
  const groupOf = (axis: 'x' | 'y', nodeId: string) => (axis === 'x' ? ux.find(nodeId) : uy.find(nodeId));
  const refAxis = (axis: 'x' | 'y', r: DimRef): { group: string; off: number } | null => {
    if (r.kind === 'node') return nodeById.has(r.id) ? { group: groupOf(axis, r.id), off: 0 } : null;
    if (r.kind === 'wall') {
      const w = walls.find((x) => x.id === r.id);
      if (!w) return null;
      const o = orient.get(w.id);
      if ((axis === 'x' && o !== 'v') || (axis === 'y' && o !== 'h')) return null;
      const t = thick(w.id) / 2;
      return { group: groupOf(axis, w.a), off: r.face === 'min' ? -t : r.face === 'max' ? t : 0 };
    }
    return null;
  };
  const hintOfGroup = (axis: 'x' | 'y') => {
    const sums = new Map<string, { s: number; n: number }>();
    for (const n of plan.nodes) {
      const g = groupOf(axis, n.id);
      const e = sums.get(g) ?? { s: 0, n: 0 };
      e.s += axis === 'x' ? n.hx : n.hy;
      e.n++;
      sums.set(g, e);
    }
    return new Map([...sums].map(([g, e]) => [g, e.s / e.n]));
  };
  const hx = hintOfGroup('x'),
    hy = hintOfGroup('y');
  const cons: Record<'x' | 'y', AxisConstraint[]> = { x: [], y: [] };
  const dimStatus = new Map<string, DimGeom['status']>();
  for (const d of plan.dimensions) {
    if (d.excluded) {
      dimStatus.set(d.id, 'excluded');
      continue;
    }
    const ra = refAxis(d.axis, d.from);
    const rb = refAxis(d.axis, d.to);
    if (!ra || !rb) {
      if (d.from.kind !== 'opening' && d.to.kind !== 'opening') dimStatus.set(d.id, 'unattached');
      continue;
    }
    if (d.value === null) {
      dimStatus.set(d.id, 'unknown');
      continue;
    }
    if (ra.group === rb.group) {
      dimStatus.set(d.id, 'unattached');
      continue;
    }
    const hints = d.axis === 'x' ? hx : hy;
    const ha = hints.get(ra.group)! + ra.off;
    const hb = hints.get(rb.group)! + rb.off;
    const sign = hb >= ha ? 1 : -1;
    // pos(b)+offb - pos(a) - offa = sign*value  =>  pos(b)-pos(a) = sign*value - offb + offa
    cons[d.axis].push({ id: d.id, a: ra.group, b: rb.group, value: sign * d.value - rb.off + ra.off, priority: d.priority });
  }
  const solve = (axis: 'x' | 'y') => {
    const hints = axis === 'x' ? hx : hy;
    const placed = new Set(plan.nodes.filter((n) => (axis === 'x' ? n.placedX : n.placedY)).map((n) => groupOf(axis, n.id)));
    const vars: AxisVar[] = [...hints].map(([id, hint]) => ({ id, hint, exact: placed.has(id) }));
    return solveAxis(vars, cons[axis], { tolerance: tol, roundEstimatesTo: 1 });
  };
  const sx = solve('x'),
    sy = solve('y');

  // 4. node positions (angled-only nodes keep hint mapping later)
  const nodes = new Map<string, Pt>();
  for (const n of plan.nodes) nodes.set(n.id, { x: sx.pos.get(groupOf('x', n.id))!, y: sy.pos.get(groupOf('y', n.id))! });
  // write solved positions back for convenience
  for (const n of plan.nodes) {
    const p = nodes.get(n.id)!;
    n.x = p.x;
    n.y = p.y;
  }

  // 5. axis maps for everything placed by hint
  const pairs = (axis: 'x' | 'y') => {
    const hints = axis === 'x' ? hx : hy;
    const res = axis === 'x' ? sx : sy;
    return [...hints].map(([g, h]) => [h, res.pos.get(g)!] as [number, number]);
  };
  const map = new PlanMap(new AxisMap(pairs('x')), new AxisMap(pairs('y')));

  // 6. wall geometry
  const wallGeoms = new Map<string, WallGeom>();
  for (const w of walls) {
    const a = nodes.get(w.a)!,
      b = nodes.get(w.b)!;
    const d = sub(b, a);
    const L = len(d);
    if (L < 0.01) continue;
    const dir = norm(d);
    wallGeoms.set(w.id, {
      id: w.id,
      wall: w,
      a,
      b,
      dir,
      normal: leftNormal(dir),
      length: L,
      thickness: thick(w.id),
      type: typeOf.get(w.id)!,
      exterior: exteriorOf.get(w.id)!,
      outsideSign: 0,
      orient: orient.get(w.id)!,
    });
  }

  // 7. faces on solved coordinates -> rooms, footprint, outside side of exterior walls
  const sFaces = planarFaces(
    nodes,
    faceWalls.filter((w) => wallGeoms.has(w.id))
  );
  const outerFaces: Pt[][] = [];
  const footprints: Pt[][] = [];
  const outerFaceIds: { verts: string[]; edges: string[] }[] = [];
  for (const f of sFaces) {
    if (f.area < -144) {
      const pts = f.verts.map((v) => nodes.get(v)!);
      outerFaces.push(pts);
      outerFaceIds.push(f);
      const offs = f.edges.map((e) => -(wallGeoms.get(e)?.thickness ?? 0) / 2);
      footprints.push(cleanPoly(insetPolygon(pts, offs)));
    }
  }
  for (const wg of wallGeoms.values()) {
    if (!wg.exterior) continue;
    const m = lerp(wg.a, wg.b, 0.5);
    const probe = add(m, mul(wg.normal, wg.thickness / 2 + 6));
    const insideAny = outerFaces.some((o) => pointInPolygon(probe, o));
    wg.outsideSign = insideAny ? -1 : 1;
  }

  const labelPos = new Map(plan.rooms.map((r) => [r.id, map.fwd({ x: r.hx, y: r.hy })]));
  const rooms: RoomGeom[] = [];
  const ceilingHeight = drawing.level?.ceilingHeight ?? 96;
  const floorToFloor = (drawing.level?.ceilingHeight ?? 96) + (drawing.level?.floorFraming ?? 11.875);
  sFaces
    .filter((f) => f.area > 4 * 144)
    .forEach((f, i) => {
      const poly = f.verts.map((v) => nodes.get(v)!);
      const offs = f.edges.map((e) => (wallGeoms.get(e)?.thickness ?? 0) / 2);
      const clear = cleanPoly(insetPolygon(poly, offs));
      const labels = plan.rooms.filter((r) => pointInPolygon(labelPos.get(r.id)!, poly));
      const name = labels.map((l) => l.name).join(' / ');
      const bb = bbox(clear);
      const lr = labels[0];
      rooms.push({
        id: labels[0]?.id ?? `face${i}`,
        name,
        labelIds: labels.map((l) => l.id),
        walls: f.edges,
        poly,
        clear,
        area: Math.abs(polygonArea(clear)),
        labelAt: labels.length ? labelPos.get(labels[0].id)! : labelPoint(clear),
        width: bb.w,
        depth: bb.h,
        kind: classifyRoom(name),
        ceilingHeight: lr?.ceilingHeight ?? ceilingHeight,
        windows: [],
        doors: [],
      });
    });
  const roomAt = (p: Pt) => rooms.find((r) => pointInPolygon(p, r.poly));

  // 8. dimensions on openings, then openings
  const openingOffsetOverride = new Map<string, number>();
  for (const d of plan.dimensions) {
    if (d.excluded || d.value === null) continue;
    const oRef = d.from.kind === 'opening' ? d.from : d.to.kind === 'opening' ? d.to : null;
    const other = d.from.kind === 'opening' ? d.to : d.from;
    if (!oRef || oRef.kind !== 'opening' || other.kind === 'opening') continue;
    const op = plan.openings.find((o) => o.id === oRef.id);
    const wg = op && wallGeoms.get(op.wallId);
    const r = refAxis(d.axis, other);
    if (!op || !wg || !r) {
      dimStatus.set(d.id, 'unattached');
      continue;
    }
    const otherPos = (d.axis === 'x' ? sx : sy).pos.get(r.group)! + r.off;
    const comp = d.axis === 'x' ? wg.dir.x : wg.dir.y;
    if (Math.abs(comp) < 0.7) {
      dimStatus.set(d.id, 'unattached');
      continue;
    }
    const aPos = d.axis === 'x' ? wg.a.x : wg.a.y;
    // current estimate of the opening reference along axis to choose the sign
    const curOff = op.offset ?? op.t * wg.length;
    const edgeShift = oRef.at === 'min' ? -op.width / 2 : oRef.at === 'max' ? op.width / 2 : 0;
    const curPos = aPos + comp * curOff + edgeShift;
    const sign = curPos >= otherPos ? 1 : -1;
    const target = otherPos + sign * d.value; // desired axis position of the opening reference
    const centerAxis = target - edgeShift;
    openingOffsetOverride.set(op.id, (centerAxis - aPos) / comp);
    dimStatus.set(d.id, 'ok');
  }

  const openings = new Map<string, OpeningGeom>();
  for (const op of plan.openings) {
    const wg = wallGeoms.get(op.wallId);
    if (!wg) continue;
    const endA = maxThickAt(wg.wall.a, wg.id, walls, wallGeoms) / 2 + 2;
    const endB = maxThickAt(wg.wall.b, wg.id, walls, wallGeoms) / 2 + 2;
    let off = openingOffsetOverride.get(op.id) ?? op.offset ?? op.t * wg.length;
    const lo = endA + op.width / 2,
      hi = wg.length - endB - op.width / 2;
    if (hi >= lo) off = Math.min(hi, Math.max(lo, off));
    else off = wg.length / 2;
    const center = add(wg.a, mul(wg.dir, off));
    const p1 = add(center, mul(wg.dir, -op.width / 2));
    const p2 = add(center, mul(wg.dir, op.width / 2));
    const side = add(center, mul(wg.normal, op.swing * (wg.thickness / 2 + 12)));
    const r = roomAt(side) ?? roomAt(add(center, mul(wg.normal, -op.swing * (wg.thickness / 2 + 12))));
    openings.set(op.id, { id: op.id, op, wall: wg, offset: off, center, p1, p2, roomName: r?.name ?? '' });
    for (const rm of rooms) {
      const inA = pointInPolygon(add(center, mul(wg.normal, wg.thickness / 2 + 6)), rm.poly);
      const inB = pointInPolygon(add(center, mul(wg.normal, -(wg.thickness / 2 + 6))), rm.poly);
      if (inA || inB) (op.kind === 'window' ? rm.windows : rm.doors).push(op.id);
    }
  }

  // 9. fixtures (mapped, snapped to walls)
  const fixtures = new Map<string, FixtureGeom>();
  for (const fx of plan.fixtures) {
    let c = map.fwd({ x: fx.hx, y: fx.hy });
    const backDir = rotatePt({ x: 0, y: -1 }, fx.rotation);
    c = snapToWall(c, backDir, fx.depth / 2, wallGeoms, 10);
    fixtures.set(fx.id, { id: fx.id, fx, center: c, rotation: fx.rotation, w: fx.width, d: fx.depth, corners: rectCorners(c, fx.width, fx.depth, fx.rotation) });
  }

  // 10. cabinet runs
  const cabinets = new Map<string, CabinetGeom>();
  for (const run of plan.cabinetRuns) {
    let a = map.fwd(run.ha),
      b = map.fwd(run.hb);
    let dir = norm(sub(b, a));
    // straighten
    if (Math.abs(dir.x) > Math.abs(dir.y) * 3) b = { x: b.x, y: a.y };
    else if (Math.abs(dir.y) > Math.abs(dir.x) * 3) b = { x: a.x, y: b.y };
    dir = norm(sub(b, a));
    const out = mul(leftNormal(dir), run.side);
    const backDir = mul(out, -1);
    let wallId: string | undefined;
    if (run.tier !== 'island') {
      const snapped = snapLineToWall(a, b, backDir, wallGeoms, 12);
      a = snapped.a;
      b = snapped.b;
      wallId = snapped.wallId;
      // extend / trim ends to perpendicular wall faces
      const ends = snapRunEnds(a, b, dir, wallGeoms, 10);
      a = ends.a;
      b = ends.b;
    }
    const L = dist(a, b);
    cabinets.set(run.id, { id: run.id, run, a, b, dir, out, length: L, depth: run.depth, units: run.units, poly: [], wallId });
  }
  resolveCabinetCorners(cabinets);
  for (const cg of cabinets.values()) {
    cg.length = dist(cg.a, cg.b);
    cg.poly = [cg.a, cg.b, add(cg.b, mul(cg.out, cg.depth)), add(cg.a, mul(cg.out, cg.depth))];
    if (cg.run.autoLayout) {
      cg.units = layoutRun(cg, [...openings.values()], [...fixtures.values()], rooms);
    }
  }

  // 11. stairs
  const stairs = new Map<string, StairGeom>();
  for (const st of plan.stairs) {
    const p1 = map.fwd({ x: Math.min(st.hx1, st.hx2), y: Math.min(st.hy1, st.hy2) });
    const p2 = map.fwd({ x: Math.max(st.hx1, st.hx2), y: Math.max(st.hy1, st.hy2) });
    const rect = { x1: Math.round(p1.x), y1: Math.round(p1.y), x2: Math.round(p2.x), y2: Math.round(p2.y) };
    const rise = st.totalRise ?? (st.goesDown && levelBelowHeights ? levelBelowHeights.floorToFloor : floorToFloor);
    const calc = computeStair(st, rect, rise);
    stairs.set(st.id, { id: st.id, st, rect, calc });
    for (const m of calc.messages)
      flags.push({
        key: `stair:${st.id}:${m.code}`,
        drawingId: did,
        severity: m.severity,
        code: 'stair',
        message: m.text,
        refs: [st.id],
        at: { x: (rect.x1 + rect.x2) / 2, y: (rect.y1 + rect.y2) / 2 },
        options: [{ label: 'Show', action: { type: 'select', id: st.id } }],
      });
  }

  // 12. notes, site
  const notes = new Map<string, { at: Pt; leader?: Pt }>();
  for (const n of plan.notes)
    notes.set(n.id, { at: map.fwd({ x: n.hx, y: n.hy }), leader: n.leader ? map.fwd({ x: n.leader.hx, y: n.leader.hy }) : undefined });
  const site = new Map<string, Pt[]>();
  for (const s of plan.site) site.set(s.id, s.pts.map((p) => map.fwd(p)));

  // 13. dimension geometry
  const dims = new Map<string, DimGeom>();
  const posOfRef = (axis: 'x' | 'y', r: DimRef): number | null => {
    if (r.kind === 'opening') {
      const og = openings.get(r.id);
      if (!og) return null;
      const comp = axis === 'x' ? og.wall.dir.x : og.wall.dir.y;
      const c = axis === 'x' ? og.center.x : og.center.y;
      return c + (r.at === 'min' ? -1 : r.at === 'max' ? 1 : 0) * Math.abs(comp) * (og.op.width / 2);
    }
    const ra = refAxis(axis, r);
    if (!ra) return null;
    return (axis === 'x' ? sx : sy).pos.get(ra.group)! + ra.off;
  };
  for (const d of plan.dimensions) {
    const a = posOfRef(d.axis, d.from);
    const b = posOfRef(d.axis, d.to);
    const perp = d.axis === 'x' ? map.my.forward(d.perpHint) : map.mx.forward(d.perpHint);
    let status = dimStatus.get(d.id) ?? 'ok';
    if (a === null || b === null) {
      dims.set(d.id, { id: d.id, dim: d, p1: { x: 0, y: 0 }, p2: { x: 0, y: 0 }, measured: NaN, status: 'unattached' });
      continue;
    }
    const conflict = [...sx.conflicts, ...sy.conflicts].find((c) => c.id === d.id);
    if (conflict) status = 'conflict';
    const p1 = d.axis === 'x' ? { x: Math.min(a, b), y: perp } : { x: perp, y: Math.min(a, b) };
    const p2 = d.axis === 'x' ? { x: Math.max(a, b), y: perp } : { x: perp, y: Math.max(a, b) };
    dims.set(d.id, { id: d.id, dim: d, p1, p2, measured: Math.abs(b - a), status });
  }

  // 14. flags from solving
  const dimLabel = (id: string) => {
    const d = plan.dimensions.find((x) => x.id === id);
    return d ? d.raw ?? formatFtIn(d.value ?? 0) : id;
  };
  for (const c of [...sx.conflicts, ...sy.conflicts]) {
    const d = plan.dimensions.find((x) => x.id === c.id)!;
    const dg = dims.get(c.id);
    const pathTxt = c.path.map(dimLabel).join(' + ');
    flags.push({
      key: `conflict:${c.id}`,
      drawingId: did,
      severity: 'error',
      code: 'dim-conflict',
      message: `Dimensions don't add up: ${dimLabel(c.id)} is written, but ${pathTxt || 'other dimensions'} give ${formatFtIn(Math.abs(c.implied))} (off by ${formatFtIn(Math.abs(Math.abs(c.implied) - Math.abs(c.value)))} incl. wall faces). The drawing currently uses ${formatFtIn(Math.abs(c.implied))}.`,
      refs: [c.id, ...c.path],
      at: dg ? lerp(dg.p1, dg.p2, 0.5) : undefined,
      options: [
        { label: `Use ${d.raw ?? formatFtIn(d.value ?? 0)}`, action: { type: 'prefer-dim', dimId: c.id } },
        { label: `Keep ${formatFtIn(Math.abs(c.implied))}`, action: { type: 'exclude-dim', dimId: c.id } },
        { label: 'Show', action: { type: 'select', id: c.id } },
      ],
    });
  }
  for (const [id, st] of dimStatus) {
    const d = plan.dimensions.find((x) => x.id === id)!;
    const dg = dims.get(id);
    if (st === 'unattached')
      flags.push({
        key: `unattached:${id}`,
        drawingId: did,
        severity: 'warning',
        code: 'dim-unattached',
        message: `Dimension ${dimLabel(id)} could not be tied to two walls, so it is not controlling the plan. Edit its ends in the inspector or delete it.`,
        refs: [id],
        at: dg && isFinite(dg.measured) ? lerp(dg.p1, dg.p2, 0.5) : undefined,
        options: [{ label: 'Show', action: { type: 'select', id } }],
      });
    if (st === 'unknown' && dg)
      flags.push({
        key: `unknown:${id}`,
        drawingId: did,
        severity: 'info',
        code: 'dim-unknown',
        message: `Dimension marked "${d.raw ?? '?'}" was estimated from the sketch as ${formatFtIn(dg.measured)}.`,
        refs: [id],
        at: lerp(dg.p1, dg.p2, 0.5),
        options: [
          { label: 'Accept estimate', action: { type: 'accept-estimate', key: `unknown:${id}` } },
          { label: 'Show', action: { type: 'select', id } },
        ],
      });
  }
  // estimated wall positions (not tied to the main dimension frame)
  const estimatedWalls = new Set<string>();
  for (const [axis, res] of [
    ['x', sx],
    ['y', sy],
  ] as const) {
    if (!res.mainComponent) continue;
    const estGroups = new Set<string>();
    for (const w of walls) {
      const o = orient.get(w.id);
      if ((axis === 'x' && o === 'v') || (axis === 'y' && o === 'h')) {
        const g = groupOf(axis, w.a);
        if (!res.determined.has(g)) {
          estGroups.add(g);
          estimatedWalls.add(w.id);
        }
      }
    }
    if (estGroups.size) {
      const ws = walls.filter((w) => estimatedWalls.has(w.id) && ((axis === 'x' && orient.get(w.id) === 'v') || (axis === 'y' && orient.get(w.id) === 'h')));
      const key = `est:${axis}:${[...estGroups].sort().join(',')}`;
      const first = wallGeoms.get(ws[0]?.id);
      flags.push({
        key,
        drawingId: did,
        severity: 'info',
        code: 'dim-estimated',
        message: `${ws.length} wall${ws.length === 1 ? '' : 's'} positioned ${axis === 'x' ? 'left–right' : 'up–down'} from the sketch scale (no written dimension), rounded to the nearest inch.`,
        refs: ws.map((w) => w.id),
        at: first ? lerp(first.a, first.b, 0.5) : undefined,
        options: [
          { label: 'Accept estimates', action: { type: 'accept-estimate', key } },
          { label: 'Show', action: { type: 'select', id: ws[0]?.id ?? '' } },
        ],
      });
    }
  }
  if (!sx.mainComponent && !sy.mainComponent && walls.length)
    flags.push({
      key: 'no-dims',
      drawingId: did,
      severity: 'warning',
      code: 'dim-estimated',
      message: 'No usable written dimensions were found; the whole plan is scaled from the sketch. Add at least one overall dimension per direction.',
      refs: [],
      options: [],
    });

  // readings needing review
  for (const r of drawing.readings) {
    if (r.accepted || r.confidence >= 0.8) continue;
    flags.push({
      key: `read:${r.id}`,
      drawingId: did,
      severity: 'warning',
      code: 'low-confidence-read',
      message: `Handwriting read as "${r.text}" with low confidence${r.alternatives.length ? ` (could be ${r.alternatives.map((a) => `"${a}"`).join(' or ')})` : ''}. Check it in Read check.`,
      refs: [r.target.id],
      at: dims.get(r.target.id) ? lerp(dims.get(r.target.id)!.p1, dims.get(r.target.id)!.p2, 0.5) : undefined,
      options: [
        { label: 'Looks right', action: { type: 'dismiss', key: `read:${r.id}` } },
        { label: 'Show', action: { type: 'select', id: r.target.id } },
      ],
    });
  }
  for (const w of walls)
    if (w.prov.source === 'ai' && w.prov.confidence < 0.6) {
      const g = wallGeoms.get(w.id);
      flags.push({
        key: `aiw:${w.id}`,
        drawingId: did,
        severity: 'warning',
        code: 'ai-disagreement',
        message: 'The two recognition passes disagreed about this wall. Check it against the sketch.',
        refs: [w.id],
        at: g ? lerp(g.a, g.b, 0.5) : undefined,
        options: [
          { label: 'Keep wall', action: { type: 'dismiss', key: `aiw:${w.id}` } },
          { label: 'Show', action: { type: 'select', id: w.id } },
        ],
      });
    }

  const allPts: Pt[] = [...nodes.values(), ...footprints.flat(), ...[...site.values()].flat(), ...[...fixtures.values()].flatMap((f) => f.corners)];
  const derived: PlanDerived = {
    nodes,
    walls: wallGeoms,
    openings,
    rooms,
    footprints,
    outerFaces,
    map,
    fixtures,
    cabinets,
    stairs,
    dims,
    notes,
    site,
    flags,
    estimatedWalls,
    bounds: bbox(allPts),
    ceilingHeight,
    floorToFloor,
  };
  flags.push(...codeChecks(project, drawing, derived));
  derived.flags = flags.filter((f) => !drawing.dismissedFlags.includes(f.key));
  return derived;
}

// ---------------------------------------------------------------- small helpers

function cleanPoly(p: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const q of p) {
    const last = out[out.length - 1];
    if (last && dist(last, q) < 0.01) continue;
    out.push(q);
  }
  // drop collinear points
  const res: Pt[] = [];
  for (let i = 0; i < out.length; i++) {
    const a = out[(i - 1 + out.length) % out.length],
      b = out[i],
      c = out[(i + 1) % out.length];
    const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cr) > 1e-6) res.push(b);
  }
  return res.length >= 3 ? res : out;
}

function maxThickAt(nodeId: string, exceptWall: string, walls: Wall[], geoms: Map<string, WallGeom>): number {
  let m = 0;
  for (const w of walls) if (w.id !== exceptWall && (w.a === nodeId || w.b === nodeId)) m = Math.max(m, geoms.get(w.id)?.thickness ?? 0);
  return m;
}

export function rectCorners(c: Pt, w: number, d: number, rot: number): Pt[] {
  return [
    { x: -w / 2, y: -d / 2 },
    { x: w / 2, y: -d / 2 },
    { x: w / 2, y: d / 2 },
    { x: -w / 2, y: d / 2 },
  ].map((p) => add(c, rotatePt(p, rot)));
}

/** Move a centre point so the back edge (centre + backDir*halfDepth) touches the nearest parallel wall face. */
function snapToWall(c: Pt, backDir: Pt, halfDepth: number, walls: Map<string, WallGeom>, maxGap: number): Pt {
  const back = add(c, mul(backDir, halfDepth));
  let best: { shift: Pt; d: number } | null = null;
  for (const wg of walls.values()) {
    if (Math.abs(dot(wg.normal, backDir)) < 0.95) continue;
    const t = projectT(back, wg.a, wg.b);
    if (t < -0.02 || t > 1.02) continue;
    const onLine = add(wg.a, mul(wg.dir, t * wg.length));
    const toFixture = mul(backDir, -1);
    const face = add(onLine, mul(wg.normal, (wg.thickness / 2) * Math.sign(dot(wg.normal, toFixture))));
    const gap = dot(sub(face, back), backDir);
    if (Math.abs(gap) <= maxGap && (!best || Math.abs(gap) < best.d)) best = { shift: mul(backDir, gap), d: Math.abs(gap) };
  }
  return best ? add(c, best.shift) : c;
}

function snapLineToWall(a: Pt, b: Pt, backDir: Pt, walls: Map<string, WallGeom>, maxGap: number): { a: Pt; b: Pt; wallId?: string } {
  const m = lerp(a, b, 0.5);
  let best: { gap: number; id: string } | null = null;
  for (const wg of walls.values()) {
    if (Math.abs(dot(wg.normal, backDir)) < 0.95) continue;
    const t = projectT(m, wg.a, wg.b);
    if (t < -0.05 || t > 1.05) continue;
    const onLine = add(wg.a, mul(wg.dir, t * wg.length));
    const face = add(onLine, mul(wg.normal, (wg.thickness / 2) * Math.sign(dot(wg.normal, mul(backDir, -1)))));
    const gap = dot(sub(face, m), backDir);
    if (Math.abs(gap) <= maxGap && (!best || Math.abs(gap) < Math.abs(best.gap))) best = { gap, id: wg.id };
  }
  if (!best) return { a, b };
  return { a: add(a, mul(backDir, best.gap)), b: add(b, mul(backDir, best.gap)), wallId: best.id };
}

function snapRunEnds(a: Pt, b: Pt, dir: Pt, walls: Map<string, WallGeom>, maxGap: number): { a: Pt; b: Pt } {
  const snapEnd = (p: Pt, outward: Pt): Pt => {
    let best: number | null = null;
    for (const wg of walls.values()) {
      if (Math.abs(dot(wg.normal, outward)) < 0.95) continue;
      const t = projectT(p, wg.a, wg.b);
      if (t < -0.05 || t > 1.05) continue;
      const onLine = add(wg.a, mul(wg.dir, t * wg.length));
      const face = add(onLine, mul(wg.normal, (wg.thickness / 2) * Math.sign(dot(wg.normal, mul(outward, -1)))));
      const gap = dot(sub(face, p), outward);
      if (Math.abs(gap) <= maxGap && (best === null || Math.abs(gap) < Math.abs(best))) best = gap;
    }
    return best === null ? p : add(p, mul(outward, best));
  };
  return { a: snapEnd(a, mul(dir, -1)), b: snapEnd(b, dir) };
}

/** Where two base runs meet at an inside corner, stop the second run at the first run's front. */
function resolveCabinetCorners(cabs: Map<string, CabinetGeom>) {
  const list = [...cabs.values()].filter((c) => c.run.tier === 'base' || c.run.tier === 'upper' || c.run.tier === 'tall');
  for (const c1 of list)
    for (const c2 of list) {
      if (c1 === c2 || c1.run.tier !== c2.run.tier) continue;
      if (Math.abs(dot(c1.dir, c2.dir)) > 0.2) continue;
      // c2 end that touches c1's back line
      for (const endKey of ['a', 'b'] as const) {
        const p = c2[endKey];
        const t = projectT(p, c1.a, c1.b);
        const onLine = lerp(c1.a, c1.b, Math.max(0, Math.min(1, t)));
        if (dist(p, onLine) > 4 || t < -0.05 || t > 1.05) continue;
        // only trim if c2 isn't already trimmed by c1
        const inward = endKey === 'a' ? c2.dir : mul(c2.dir, -1);
        if (dot(inward, c1.out) < 0.5) continue;
        c2[endKey] = add(p, mul(inward, c1.depth));
        if (c1.run.autoLayout) (c1 as CabinetGeom & { corner?: boolean }).corner = true;
      }
    }
}

export { CODE };
