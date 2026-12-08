import type { Pt } from './types';

export const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Pt, b: Pt): number => a.x * b.x + a.y * b.y;
export const cross = (a: Pt, b: Pt): number => a.x * b.y - a.y * b.x;
export const len = (a: Pt): number => Math.hypot(a.x, a.y);
export const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
export const norm = (a: Pt): Pt => {
  const l = len(a) || 1;
  return { x: a.x / l, y: a.y / l };
};
/** Left normal of a direction in a y-down frame (rotate +90° visually counter-clockwise). */
export const leftNormal = (d: Pt): Pt => ({ x: d.y, y: -d.x });
export const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const mid = (a: Pt, b: Pt): Pt => lerp(a, b, 0.5);

export function projectT(p: Pt, a: Pt, b: Pt): number {
  const d = sub(b, a);
  const l2 = dot(d, d) || 1;
  return dot(sub(p, a), d) / l2;
}

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const t = Math.max(0, Math.min(1, projectT(p, a, b)));
  return dist(p, lerp(a, b, t));
}

/** Intersection of segments ab and cd; returns params (t on ab, u on cd) or null if parallel. */
export function segIntersect(a: Pt, b: Pt, c: Pt, d: Pt): { t: number; u: number; p: Pt } | null {
  const r = sub(b, a);
  const s = sub(d, c);
  const den = cross(r, s);
  if (Math.abs(den) < 1e-9) return null;
  const qp = sub(c, a);
  const t = cross(qp, s) / den;
  const u = cross(qp, r) / den;
  return { t, u, p: add(a, mul(r, t)) };
}

/** Intersection of two infinite lines (point + direction). */
export function lineIntersect(p: Pt, d: Pt, q: Pt, e: Pt): Pt | null {
  const den = cross(d, e);
  if (Math.abs(den) < 1e-9) return null;
  const t = cross(sub(q, p), e) / den;
  return add(p, mul(d, t));
}

export function polygonArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function bbox(pts: Pt[]): { minX: number; minY: number; maxX: number; maxY: number; w: number; h: number } {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!pts.length) minX = minY = maxX = maxY = 0;
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

export function centroid(pts: Pt[]): Pt {
  let a = 0,
    cx = 0,
    cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const f = p.x * q.y - q.x * p.y;
    a += f;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const b = bbox(pts);
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

/**
 * A point well inside a polygon (pole of inaccessibility, coarse grid search) – used to place room labels.
 */
export function labelPoint(poly: Pt[]): Pt {
  const c = centroid(poly);
  if (pointInPolygon(c, poly) && edgeDistance(c, poly) > 12) return c;
  const b = bbox(poly);
  let best = c;
  let bestD = -1;
  const n = 14;
  for (let i = 1; i < n; i++) {
    for (let j = 1; j < n; j++) {
      const p = { x: b.minX + (b.w * i) / n, y: b.minY + (b.h * j) / n };
      if (!pointInPolygon(p, poly)) continue;
      const d = edgeDistance(p, poly);
      if (d > bestD) {
        bestD = d;
        best = p;
      }
    }
  }
  return best;
}

export function edgeDistance(p: Pt, poly: Pt[]): number {
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) d = Math.min(d, distToSegment(p, poly[i], poly[(i + 1) % poly.length]));
  return d;
}

/** Inset a simple polygon; each edge i moved inward by offsets[i]. Works for CCW/CW automatically. */
export function insetPolygon(poly: Pt[], offsets: number[]): Pt[] {
  const n = poly.length;
  if (n < 3) return poly;
  const sign = polygonArea(poly) > 0 ? 1 : -1; // y-down: positive area = clockwise visually
  const lines = poly.map((p, i) => {
    const q = poly[(i + 1) % n];
    const d = norm(sub(q, p));
    // inward normal: for positive (shoelace) area in y-down coords the interior is to the right of travel
    const inward = sign > 0 ? { x: -d.y, y: d.x } : { x: d.y, y: -d.x };
    return { p: add(p, mul(inward, offsets[i] ?? 0)), d };
  });
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const prev = lines[(i - 1 + n) % n];
    const cur = lines[i];
    const x = lineIntersect(prev.p, prev.d, cur.p, cur.d);
    out.push(x ?? cur.p);
  }
  return out;
}

export function rotatePt(p: Pt, deg: number, c: Pt = { x: 0, y: 0 }): Pt {
  const r = (deg * Math.PI) / 180;
  const cs = Math.cos(r),
    sn = Math.sin(r);
  const dx = p.x - c.x,
    dy = p.y - c.y;
  return { x: c.x + dx * cs - dy * sn, y: c.y + dx * sn + dy * cs };
}

export function median(vals: number[]): number {
  if (!vals.length) return NaN;
  const s = [...vals].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Monotone piecewise-linear axis map built from (hint, solved) pairs. */
export class AxisMap {
  private from: number[] = [];
  private to: number[] = [];
  constructor(pairs: [number, number][]) {
    const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
    for (const [f, t] of sorted) {
      const n = this.from.length;
      if (n && Math.abs(f - this.from[n - 1]) < 1e-6) {
        this.to[n - 1] = (this.to[n - 1] + t) / 2;
        continue;
      }
      if (n && t <= this.to[n - 1]) continue; // keep monotone
      this.from.push(f);
      this.to.push(t);
    }
  }
  get size(): number {
    return this.from.length;
  }
  private static interp(xs: number[], ys: number[], v: number): number {
    const n = xs.length;
    if (n === 0) return v;
    if (n === 1) return ys[0] + (v - xs[0]);
    if (v <= xs[0]) return ys[0] + (v - xs[0]) * ((ys[1] - ys[0]) / (xs[1] - xs[0] || 1));
    if (v >= xs[n - 1]) return ys[n - 1] + (v - xs[n - 1]) * ((ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2] || 1));
    let lo = 0,
      hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (xs[m] <= v) lo = m;
      else hi = m;
    }
    const t = (v - xs[lo]) / (xs[hi] - xs[lo] || 1);
    return ys[lo] + t * (ys[hi] - ys[lo]);
  }
  forward(v: number): number {
    return AxisMap.interp(this.from, this.to, v);
  }
  inverse(v: number): number {
    return AxisMap.interp(this.to, this.from, v);
  }
}

export class PlanMap {
  constructor(public mx: AxisMap, public my: AxisMap) {}
  fwd(p: Pt): Pt {
    return { x: this.mx.forward(p.x), y: this.my.forward(p.y) };
  }
  inv(p: Pt): Pt {
    return { x: this.mx.inverse(p.x), y: this.my.inverse(p.y) };
  }
  /** Map a length along an axis near a hint position (local scale). */
  scaleX(at: number): number {
    return (this.mx.forward(at + 6) - this.mx.forward(at - 6)) / 12;
  }
  scaleY(at: number): number {
    return (this.my.forward(at + 6) - this.my.forward(at - 6)) / 12;
  }
}

let idCounter = 0;
export function uid(prefix = 'id'): string {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}${idCounter.toString(36)}`;
}
