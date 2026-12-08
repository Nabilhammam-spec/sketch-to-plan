// Solver for 2D line drawings (elevations, details): x and y coordinate clusters are axis
// variables, handwritten dimensions are hard constraints, everything else follows the sketch.
import type { Drawing, Detail2D, Flag, Pt, DPrim } from './types';
import { solveAxis, type AxisConstraint, type AxisVar } from './solver';
import { AxisMap } from './geometry';
import { formatFtIn } from './units';

export interface DetailDerived {
  pts: Map<string, Pt>;
  dims: Map<string, { p1: Pt; p2: Pt; measured: number; status: 'ok' | 'conflict' | 'unknown' | 'excluded' | 'unattached' }>;
  labels: Map<string, { at: Pt; leader?: Pt }>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number; w: number; h: number };
  flags: Flag[];
}

const key = (v: number) => (Math.round(v * 1000) / 1000).toFixed(3);

export function solveDetail(drawing: Drawing, tolerance = 0.125): DetailDerived {
  const det = drawing.detail!;
  const flags: Flag[] = [];
  const ptById = new Map(det.points.map((p) => [p.id, p]));
  const solved: Record<'x' | 'y', Map<string, number>> = { x: new Map(), y: new Map() };
  const status = new Map<string, 'ok' | 'conflict' | 'unknown' | 'excluded' | 'unattached'>();
  const maps: Record<'x' | 'y', AxisMap> = { x: new AxisMap([]), y: new AxisMap([]) };

  for (const axis of ['x', 'y'] as const) {
    const hintOf = (id: string) => {
      const p = ptById.get(id);
      return p ? (axis === 'x' ? p.hx : p.hy) : NaN;
    };
    const vars = new Map<string, AxisVar>();
    for (const p of det.points) {
      const k = key(axis === 'x' ? p.hx : p.hy);
      if (!vars.has(k)) vars.set(k, { id: k, hint: Number(k) });
    }
    const cons: AxisConstraint[] = [];
    for (const d of det.dims) {
      const dAxis = d.axis === 'diameter' ? 'x' : d.axis;
      if (dAxis !== axis) continue;
      if (d.excluded) {
        status.set(d.id, 'excluded');
        continue;
      }
      const ha = hintOf(d.from),
        hb = hintOf(d.to);
      if (Number.isNaN(ha) || Number.isNaN(hb)) {
        status.set(d.id, 'unattached');
        continue;
      }
      if (d.value === null) {
        status.set(d.id, 'unknown');
        continue;
      }
      const [a, b] = ha <= hb ? [key(ha), key(hb)] : [key(hb), key(ha)];
      if (a === b) continue;
      cons.push({ id: d.id, a, b, value: d.value, priority: d.priority });
    }
    const res = solveAxis([...vars.values()], cons, { tolerance, roundEstimatesTo: 0.25 });
    for (const c of cons) status.set(c.id, res.applied.has(c.id) ? 'ok' : 'conflict');
    for (const c of res.conflicts) {
      const d = det.dims.find((x) => x.id === c.id)!;
      flags.push({
        key: `dconf:${c.id}`,
        drawingId: drawing.id,
        severity: 'error',
        code: 'dim-conflict',
        message: `Dimension ${d.raw ?? formatFtIn(c.value)} conflicts with other dimensions (they add up to ${formatFtIn(c.implied)}).`,
        refs: [c.id, ...c.path],
        options: [
          { label: `Use ${d.raw ?? formatFtIn(c.value)}`, action: { type: 'prefer-dim', dimId: c.id } },
          { label: 'Ignore this dimension', action: { type: 'exclude-dim', dimId: c.id } },
          { label: 'Keep as drawn', action: { type: 'dismiss', key: `dconf:${c.id}` } },
        ],
      });
    }
    for (const [k, v] of res.pos) solved[axis].set(k, v);
    maps[axis] = new AxisMap([...vars.values()].map((v) => [v.hint, res.pos.get(v.id) ?? v.hint]));
  }

  const pts = new Map<string, Pt>();
  for (const p of det.points) pts.set(p.id, { x: solved.x.get(key(p.hx)) ?? p.hx, y: solved.y.get(key(p.hy)) ?? p.hy });

  const dims: DetailDerived['dims'] = new Map();
  for (const d of det.dims) {
    const a = pts.get(d.from),
      b = pts.get(d.to);
    if (!a || !b) {
      dims.set(d.id, { p1: { x: 0, y: 0 }, p2: { x: 0, y: 0 }, measured: 0, status: 'unattached' });
      continue;
    }
    const axis = d.axis === 'diameter' ? 'x' : d.axis;
    const perp = axis === 'x' ? maps.y.forward(d.perpHint) : maps.x.forward(d.perpHint);
    const p1 = axis === 'x' ? { x: a.x, y: perp } : { x: perp, y: a.y };
    const p2 = axis === 'x' ? { x: b.x, y: perp } : { x: perp, y: b.y };
    dims.set(d.id, { p1, p2, measured: Math.abs(axis === 'x' ? b.x - a.x : b.y - a.y), status: status.get(d.id) ?? 'ok' });
    if (d.value === null)
      flags.push({
        key: `dunk:${d.id}`,
        drawingId: drawing.id,
        severity: 'warning',
        code: 'dim-unknown',
        message: `Dimension marked "?" — estimated as ${formatFtIn(Math.abs(axis === 'x' ? b.x - a.x : b.y - a.y))} from the sketch.`,
        refs: [d.id],
        options: [{ label: 'Accept estimate', action: { type: 'dismiss', key: `dunk:${d.id}` } }],
      });
  }
  const labels: DetailDerived['labels'] = new Map();
  for (const l of det.labels)
    labels.set(l.id, {
      at: { x: maps.x.forward(l.hx), y: maps.y.forward(l.hy) },
      leader: l.leader ? { x: maps.x.forward(l.leader.hx), y: maps.y.forward(l.leader.hy) } : undefined,
    });

  for (const r of drawing.readings)
    if (!r.accepted && r.confidence < 0.8)
      flags.push({
        key: `read:${r.id}`,
        drawingId: drawing.id,
        severity: 'warning',
        code: 'low-confidence-read',
        message: `Check handwriting: read "${r.text}"${r.alternatives.length ? ` (or ${r.alternatives.map((a) => `"${a}"`).join(', ')})` : ''}.`,
        refs: [r.target.id],
        options: [{ label: `Accept "${r.text}"`, action: { type: 'dismiss', key: `read:${r.id}` } }],
      });

  const all = [...pts.values(), ...[...labels.values()].map((l) => l.at)];
  const xs = all.map((p) => p.x),
    ys = all.map((p) => p.y);
  const minX = xs.length ? Math.min(...xs) : 0,
    minY = ys.length ? Math.min(...ys) : 0,
    maxX = xs.length ? Math.max(...xs) : 1,
    maxY = ys.length ? Math.max(...ys) : 1;
  return {
    pts,
    dims,
    labels,
    bounds: { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY },
    flags: flags.filter((f) => !drawing.dismissedFlags.includes(f.key)),
  };
}

/** Geometry of a primitive in solved coordinates. */
export function primGeom(p: DPrim, pts: Map<string, Pt>): { kind: 'poly'; pts: Pt[]; closed: boolean } | { kind: 'ellipse'; c: Pt; rx: number; ry: number } {
  const ps = p.pts.map((id) => pts.get(id)).filter(Boolean) as Pt[];
  if (p.type === 'rect' && ps.length >= 2) {
    const [a, b] = ps;
    return { kind: 'poly', pts: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }], closed: true };
  }
  if ((p.type === 'circle' || p.type === 'ellipse') && ps.length >= 2) {
    const [a, b] = ps;
    let rx = Math.abs(b.x - a.x) / 2,
      ry = Math.abs(b.y - a.y) / 2;
    if (p.type === 'circle') rx = ry = (rx + ry) / 2;
    return { kind: 'ellipse', c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, rx, ry };
  }
  return { kind: 'poly', pts: ps, closed: p.type === 'polygon' };
}

export type { Detail2D };
