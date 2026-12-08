// Advisory code checks (2024 IRC). They raise flags; they never change the drawing.
import type { Project, Drawing, Flag, Pt } from '../types';
import type { PlanDerived } from '../plan';
import { CODE } from '../defaults';
import { formatFtIn } from '../units';
import { add, mul, dot, sub, rotatePt, dist, distToSegment, lerp } from '../geometry';

export function codeChecks(_project: Project, drawing: Drawing, d: PlanDerived): Flag[] {
  if (drawing.kind !== 'floor-plan') return [];
  const flags: Flag[] = [];
  const did = drawing.id;
  const push = (key: string, message: string, at: Pt | undefined, id: string, severity: Flag['severity'] = 'warning', code: Flag['code'] = 'code-check') =>
    flags.push({ key, drawingId: did, severity, code, message, refs: [id], at, options: [{ label: 'Dismiss', action: { type: 'dismiss', key } }, { label: 'Show', action: { type: 'select', id } }] });

  for (const r of d.rooms) {
    if (r.kind === 'bed') {
      if (r.area < CODE.habitableMinArea) push(`room-area:${r.id}`, `${r.name} is ${Math.round(r.area / 144)} SF; habitable rooms need at least 70 SF (IRC R304.1).`, r.labelAt, r.id);
      if (Math.min(r.width, r.depth) < CODE.habitableMinDim) push(`room-dim:${r.id}`, `${r.name} is only ${formatFtIn(Math.min(r.width, r.depth))} wide; minimum 7'-0" (IRC R304.2).`, r.labelAt, r.id);
      if (!r.windows.length) push(`egress:${r.id}`, `${r.name} has no window. Sleeping rooms need an emergency escape opening (IRC R310).`, r.labelAt, r.id);
    }
    if (r.kind === 'hall' && Math.min(r.width, r.depth) < CODE.hallMinWidth)
      push(`hall:${r.id}`, `${r.name} is ${formatFtIn(Math.min(r.width, r.depth))} wide; hallways need 3'-0" minimum (IRC R311.6).`, r.labelAt, r.id);
  }

  // egress door
  const extDoors = [...d.openings.values()].filter((o) => o.op.kind === 'door' && o.wall.exterior && o.op.style !== 'garage');
  if (d.walls.size && !extDoors.some((o) => o.op.width >= CODE.egressDoorMinWidth))
    flags.push({
      key: 'egress-door',
      drawingId: did,
      severity: 'info',
      code: 'code-check',
      message: 'No exterior door of 3\'-0" or wider was found on this level. At least one egress door is required (IRC R311.2) if this is the entry level.',
      refs: [],
      options: [{ label: 'Dismiss', action: { type: 'dismiss', key: 'egress-door' } }],
    });

  const walls = [...d.walls.values()];
  const obstacles = (exceptId: string) => {
    const segs: [Pt, Pt][] = [];
    for (const w of walls) {
      const n = mul(w.normal, w.thickness / 2);
      segs.push([add(w.a, n), add(w.b, n)], [sub(w.a, n), sub(w.b, n)]);
    }
    for (const f of d.fixtures.values()) if (f.id !== exceptId) for (let i = 0; i < 4; i++) segs.push([f.corners[i], f.corners[(i + 1) % 4]]);
    return segs;
  };
  const rayHit = (o: Pt, dir: Pt, segs: [Pt, Pt][], max = 240) => {
    let best = max;
    for (const [a, b] of segs) {
      const r = dir,
        s = sub(b, a);
      const den = r.x * s.y - r.y * s.x;
      if (Math.abs(den) < 1e-9) continue;
      const q = sub(a, o);
      const t = (q.x * s.y - q.y * s.x) / den;
      const u = (q.x * r.y - q.y * r.x) / den;
      if (t > 0.01 && u >= 0 && u <= 1) best = Math.min(best, t);
    }
    return best;
  };

  for (const f of d.fixtures.values()) {
    const segs = obstacles(f.id);
    const right = rotatePt({ x: 1, y: 0 }, f.rotation);
    const front = rotatePt({ x: 0, y: 1 }, f.rotation);
    if (f.fx.kind === 'toilet') {
      const side = Math.min(rayHit(f.center, right, segs), rayHit(f.center, mul(right, -1), segs));
      if (side < CODE.toiletSideClear - 0.5) push(`wc-side:${f.id}`, `Toilet centreline is ${formatFtIn(side)} from the nearest wall or fixture; 15" minimum (IRC R307.1).`, f.center, f.id, 'warning', 'clearance');
      const frontEdge = add(f.center, mul(front, f.d / 2));
      const fr = rayHit(frontEdge, front, segs);
      if (fr < CODE.toiletFrontClear - 0.5) push(`wc-front:${f.id}`, `Only ${formatFtIn(fr)} clear in front of the toilet; 21" minimum (IRC R307.1).`, f.center, f.id, 'warning', 'clearance');
    }
    if (f.fx.kind === 'shower') {
      if (Math.min(f.w, f.d) < CODE.showerMinSide || f.w * f.d < CODE.showerMinArea)
        push(`shower:${f.id}`, `Shower ${formatFtIn(f.w)} × ${formatFtIn(f.d)} is below the 30" × 30" / 900 sq in minimum (IRC P2708.1).`, f.center, f.id, 'warning', 'clearance');
    }
  }

  // door swings hitting each other or fixtures
  const swings = [...d.openings.values()].filter((o) => o.op.kind === 'door' && (o.op.style === 'swing' || o.op.style === 'double'));
  const hingePt = (o: (typeof swings)[number]) => (o.op.hinge === 'a' ? o.p1 : o.p2);
  const sideOf = (o: (typeof swings)[number]) => mul(o.wall.normal, o.op.swing);
  for (let i = 0; i < swings.length; i++)
    for (let j = i + 1; j < swings.length; j++) {
      const A = swings[i],
        B = swings[j];
      const ha = hingePt(A),
        hb = hingePt(B);
      const ra = A.op.style === 'double' ? A.op.width / 2 : A.op.width;
      const rb = B.op.style === 'double' ? B.op.width / 2 : B.op.width;
      if (dist(ha, hb) >= ra + rb - 1) continue;
      // both arcs on the same side of each other
      const ca = add(A.center, mul(sideOf(A), ra / 2));
      const cb = add(B.center, mul(sideOf(B), rb / 2));
      if (dist(ca, cb) < (ra + rb) / 2) push(`swing:${A.id}:${B.id}`, `Door swings of ${A.op.mark} and ${B.op.mark} overlap.`, lerp(A.center, B.center, 0.5), A.id, 'warning', 'clearance');
    }
  for (const o of swings) {
    const r = o.op.style === 'double' ? o.op.width / 2 : o.op.width;
    const h = hingePt(o);
    const side = sideOf(o);
    for (const f of d.fixtures.values()) {
      if (['bed', 'sofa', 'chair', 'table', 'desk', 'nightstand', 'dresser', 'closet-rod', 'generic'].includes(f.fx.kind)) continue;
      const inside = f.corners.some((c) => dist(c, h) < r - 1 && dot(sub(c, o.center), side) > 1);
      const edgeHit = f.corners.some((c, i) => distToSegment(h, c, f.corners[(i + 1) % 4]) < r - 1 && dot(sub(lerp(c, f.corners[(i + 1) % 4], 0.5), o.center), side) > 1);
      if (inside || edgeHit) push(`swing-fx:${o.id}:${f.id}`, `Door ${o.op.mark} swings into the ${f.fx.kind.replace('-', ' ')}.`, o.center, o.id, 'warning', 'clearance');
    }
  }
  return flags;
}
