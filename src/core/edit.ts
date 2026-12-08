// Direct-manipulation edits on a plan: moving a wall line, resizing a room, moving an opening.
//
// Wall positions come from written dimensions where there are any, and from sketch hints
// otherwise. Moving a wall therefore shifts the hints of every node on that straight wall line
// AND changes each written dimension that ends on the line, so the solver agrees with the move
// and the rest of the plan stays where it was.
import type { Plan, DimRef, Dimension } from './types';
import type { PlanDerived, RoomGeom } from './plan';
import { wallOrientHint } from './plan';
import { formatFtIn } from './units';

type Axis = 'x' | 'y';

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
    if (ra !== rb) this.p.set(rb, ra);
  }
}

/** Axis groups exactly as the plan solver builds them: nodes joined by vertical walls share x, by horizontal walls share y. */
function axisGroups(plan: Plan, axis: Axis): UF {
  const uf = new UF();
  for (const n of plan.nodes) uf.find(n.id);
  for (const w of plan.walls) {
    if (w.a === w.b) continue;
    const o = wallOrientHint(plan, w);
    if ((axis === 'x' && o === 'v') || (axis === 'y' && o === 'h')) uf.union(w.a, w.b);
  }
  return uf;
}

function refGroup(plan: Plan, uf: UF, axis: Axis, r: DimRef): string | null {
  if (r.kind === 'node') return plan.nodes.some((n) => n.id === r.id) ? uf.find(r.id) : null;
  if (r.kind === 'wall') {
    const w = plan.walls.find((x) => x.id === r.id);
    if (!w) return null;
    const o = wallOrientHint(plan, w);
    if ((axis === 'x' && o !== 'v') || (axis === 'y' && o !== 'h')) return null;
    return uf.find(w.a);
  }
  return null;
}

const setDimValue = (d: Dimension, v: number) => {
  d.value = Math.round(v * 16) / 16;
  d.raw = formatFtIn(d.value);
  d.prov = { source: 'user', confidence: 1 };
};

/** Which axis a wall moves along when dragged (its normal), or null for angled walls. */
export function wallMoveAxis(plan: Plan, wallId: string): Axis | null {
  const w = plan.walls.find((x) => x.id === wallId);
  if (!w) return null;
  const o = wallOrientHint(plan, w);
  return o === 'v' ? 'x' : o === 'h' ? 'y' : null;
}

/**
 * Move the straight wall line that `wallId` belongs to by `delta` inches along its normal axis
 * (x for vertical walls, y for horizontal ones). Angled walls move both ends by `delta` along
 * their normal. Mutates `plan`. Returns an error message when the move would collapse a wall
 * or a dimension, in which case nothing is changed.
 */
export function moveWallLine(plan: Plan, pd: PlanDerived, wallId: string, delta: number): string | null {
  const w = plan.walls.find((x) => x.id === wallId);
  if (!w || !delta) return null;
  const axis = wallMoveAxis(plan, wallId);
  if (!axis) {
    const wg = pd.walls.get(wallId);
    if (!wg) return null;
    for (const id of new Set([w.a, w.b])) {
      const n = plan.nodes.find((x) => x.id === id)!;
      n.hx += wg.normal.x * delta;
      n.hy += wg.normal.y * delta;
    }
    return null;
  }
  const uf = axisGroups(plan, axis);
  const g = uf.find(w.a);
  const members = plan.nodes.filter((n) => uf.find(n.id) === g);
  const memberIds = new Set(members.map((n) => n.id));
  const coord = (id: string) => {
    const p = pd.nodes.get(id);
    return p ? (axis === 'x' ? p.x : p.y) : NaN;
  };

  // walls that stretch: perpendicular walls with exactly one end on the line must not collapse or flip
  for (const x of plan.walls) {
    const inA = memberIds.has(x.a),
      inB = memberIds.has(x.b);
    if (inA === inB) continue;
    const [on, off] = inA ? [x.a, x.b] : [x.b, x.a];
    const before = coord(on) - coord(off);
    const after = before + delta;
    if (Math.abs(before) > 0.5 && (Math.sign(after) !== Math.sign(before) || Math.abs(after) < 2)) return 'That would make a connecting wall too short. Move it less, or delete the wall in the way first.';
  }

  // parallel walls that face the moving line must keep some clear space and stay on their side
  const want = axis === 'x' ? 'v' : 'h';
  const along = (p: { x: number; y: number }) => (axis === 'x' ? p.y : p.x);
  const across = (p: { x: number; y: number }) => (axis === 'x' ? p.x : p.y);
  const lineWalls = [...pd.walls.values()].filter((g2) => g2.orient === want && memberIds.has(g2.wall.a) && memberIds.has(g2.wall.b));
  for (const ow of pd.walls.values()) {
    if (ow.orient !== want || ow.wall.kind === 'separator' || memberIds.has(ow.wall.a)) continue;
    for (const gw of lineWalls) {
      if (gw.wall.kind === 'separator') continue;
      const lo = Math.max(Math.min(along(gw.a), along(gw.b)), Math.min(along(ow.a), along(ow.b)));
      const hi = Math.min(Math.max(along(gw.a), along(gw.b)), Math.max(along(ow.a), along(ow.b)));
      if (hi - lo < 1) continue;
      const before = across(gw.a) - across(ow.a);
      const after = before + delta;
      const minGap = (gw.thickness + ow.thickness) / 2 + 2;
      if (Math.sign(after) !== Math.sign(before) || Math.abs(after) < minGap) return 'That would run into another wall. Move it less.';
    }
  }

  // group hint means, the way the solver decides each dimension's direction
  const hintMean = new Map<string, { s: number; n: number }>();
  for (const n of plan.nodes) {
    const k = uf.find(n.id);
    const e = hintMean.get(k) ?? { s: 0, n: 0 };
    e.s += axis === 'x' ? n.hx : n.hy;
    e.n++;
    hintMean.set(k, e);
  }
  const hint = (k: string) => {
    const e = hintMean.get(k)!;
    return e.s / e.n;
  };

  const changes: { d: Dimension; v: number }[] = [];
  for (const d of plan.dimensions) {
    if (d.axis !== axis || d.value === null || d.from.kind === 'opening' || d.to.kind === 'opening') continue;
    const ga = refGroup(plan, uf, axis, d.from),
      gb = refGroup(plan, uf, axis, d.to);
    if (!ga || !gb || ga === gb) continue;
    if (ga !== g && gb !== g) continue;
    const other = ga === g ? gb : ga;
    const v = d.value + (hint(g) >= hint(other) ? delta : -delta);
    if (v < 1) return 'That would shrink a dimension to nothing. Move it less.';
    changes.push({ d, v });
  }
  for (const c of changes) setDimValue(c.d, c.v);
  if (changes.length) {
    // held by dimensions: shift hints by the same amount so the least-squares fit is unchanged
    for (const n of members) {
      if (axis === 'x') n.hx += delta;
      else n.hy += delta;
    }
  } else {
    // free-standing line: pin it exactly where it is now plus the move
    const at = coord(w.a) + delta;
    for (const n of members) {
      if (axis === 'x') n.hx = at;
      else n.hy = at;
      if (axis === 'x') n.placedX = true;
      else n.placedY = true;
    }
  }
  return null;
}

/**
 * Change a room's clear width (axis x) or depth (axis y) by moving one of its walls.
 * `side` picks the wall that moves: 'max' = right / bottom, 'min' = left / top.
 */
export function setRoomSize(plan: Plan, pd: PlanDerived, room: RoomGeom, axis: Axis, size: number, side: 'min' | 'max'): string | null {
  const first = setRoomSide(plan, pd, room, axis, size, side);
  if (!first) return null;
  // the preferred wall is blocked: try the opposite one before giving up
  return setRoomSide(plan, pd, room, axis, size, side === 'max' ? 'min' : 'max') ? first : null;
}

function setRoomSide(plan: Plan, pd: PlanDerived, room: RoomGeom, axis: Axis, size: number, side: 'min' | 'max'): string | null {
  const cur = axis === 'x' ? room.width : room.depth;
  const delta = size - cur;
  if (Math.abs(delta) < 1 / 32) return null;
  const xs = room.poly.map((p) => (axis === 'x' ? p.x : p.y));
  const edge = side === 'max' ? Math.max(...xs) : Math.min(...xs);
  const want = axis === 'x' ? 'v' : 'h';
  let best: { id: string; len: number } | null = null;
  for (const id of new Set(room.walls)) {
    const wg = pd.walls.get(id);
    if (!wg || wg.orient !== want) continue;
    const at = axis === 'x' ? wg.a.x : wg.a.y;
    if (Math.abs(at - edge) > 0.5) continue;
    if (!best || wg.length > best.len) best = { id, len: wg.length };
  }
  if (!best) return `This room has no straight ${side === 'max' ? (axis === 'x' ? 'right' : 'bottom') : axis === 'x' ? 'left' : 'top'} wall to move. Try the other side.`;
  return moveWallLine(plan, pd, best.id, side === 'max' ? delta : -delta);
}

/**
 * Move an opening to `offset` inches (centre, from the wall's node a) on `wallId`.
 * Written dimensions to the opening follow it; if it moves to another wall they no longer apply and are removed.
 */
export function moveOpening(plan: Plan, pd: PlanDerived, openingId: string, wallId: string, offset: number): void {
  const o = plan.openings.find((x) => x.id === openingId);
  const og = pd.openings.get(openingId);
  const wg = pd.walls.get(wallId);
  if (!o || !og || !wg) return;
  const hostChanged = o.wallId !== wallId;
  if (hostChanged) {
    plan.dimensions = plan.dimensions.filter((d) => !((d.from.kind === 'opening' && d.from.id === o.id) || (d.to.kind === 'opening' && d.to.id === o.id)));
  } else {
    const shift = offset - og.offset;
    for (const d of plan.dimensions) {
      if (d.value === null) continue;
      const ref = d.from.kind === 'opening' && d.from.id === o.id ? d.from : d.to.kind === 'opening' && d.to.id === o.id ? d.to : null;
      if (!ref || ref.kind !== 'opening') continue;
      const comp = d.axis === 'x' ? wg.dir.x : wg.dir.y;
      const dg = pd.dims.get(d.id);
      if (!dg || Math.abs(comp) < 0.7) continue;
      const edge = ref.at === 'min' ? -o.width / 2 : ref.at === 'max' ? o.width / 2 : 0;
      const refPos = (d.axis === 'x' ? og.center.x : og.center.y) + edge;
      const c1 = d.axis === 'x' ? dg.p1.x : dg.p1.y,
        c2 = d.axis === 'x' ? dg.p2.x : dg.p2.y;
      const otherPos = Math.abs(c1 - refPos) > Math.abs(c2 - refPos) ? c1 : c2;
      const v = d.value + (refPos >= otherPos ? 1 : -1) * shift * comp;
      if (v >= 0) setDimValue(d, v);
    }
  }
  o.wallId = wallId;
  o.t = Math.max(0, Math.min(1, offset / wg.length));
  o.offset = undefined;
}
