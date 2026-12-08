// Automatic cabinet layout along a run.
import type { CabinetUnit, CabinetUnitKind, Pt } from '../types';
import type { CabinetGeom, OpeningGeom, FixtureGeom, RoomGeom } from '../plan';
import { dot, sub, projectT, dist, pointInPolygon, lerp } from '../geometry';

export const CAB = {
  baseDepth: 24,
  baseHeight: 34.5,
  counter: 1.5,
  toeKick: 4,
  upperDepth: 12,
  upperHeight: 30,
  upperBottom: 54,
  tallHeight: 90,
  vanityDepth: 21,
  vanityHeight: 34,
  widths: [36, 33, 30, 27, 24, 21, 18, 15, 12, 9],
  maxFiller: 3,
};

interface Fixed {
  start: number;
  end: number;
  kind: CabinetUnitKind;
  label?: string;
}

/** Fill a gap with standard 3" increment cabinets; leftover (< 3") becomes a filler at the wall end. */
export function fillGap(gap: number, kind: CabinetUnitKind = 'door', fillerAtStart = false): CabinetUnit[] {
  if (gap < 0.5) return [];
  if (gap < 9) return [{ kind: 'filler', width: round8(gap) }];
  const n = Math.max(1, Math.ceil(gap / 36));
  const base = Math.max(9, Math.floor(gap / n / 3) * 3);
  const widths = Array(n).fill(base) as number[];
  let rem = gap - base * n;
  for (let i = 0; i < n && rem >= 3; i++) {
    const add = Math.min(36 - widths[i], Math.floor(rem / 3) * 3);
    widths[i] += add;
    rem -= add;
  }
  const units: CabinetUnit[] = widths.map((w) => ({ kind: w <= 18 && kind === 'door' ? 'door' : kind, width: w }));
  if (rem > 0.06) {
    const f: CabinetUnit = { kind: 'filler', width: round8(rem) };
    if (fillerAtStart) units.unshift(f);
    else units.push(f);
  }
  return units;
}

const round8 = (v: number) => Math.round(v * 8) / 8;

export function layoutRun(cg: CabinetGeom, openings: OpeningGeom[], fixtures: FixtureGeom[], rooms: RoomGeom[]): CabinetUnit[] {
  const L = cg.length;
  const tier = cg.run.tier;
  const along = (p: Pt) => dot(sub(p, cg.a), cg.dir);
  const inRun = (p: Pt) => {
    const t = projectT(p, cg.a, cg.b);
    const off = dot(sub(p, cg.a), cg.out);
    return t > -0.05 && t < 1.05 && off > -14 && off < cg.depth + 14;
  };
  const mid = lerp(cg.a, cg.b, 0.5);
  const room = rooms.find((r) => pointInPolygon({ x: mid.x + cg.out.x * 12, y: mid.y + cg.out.y * 12 }, r.poly));
  const isKitchen = !!room && /kitchen|kit\b/i.test(room.name);
  const fixed: Fixed[] = [];
  const place = (center: number, width: number, kind: CabinetUnitKind, label?: string) => {
    let s = Math.max(0, Math.min(L - width, center - width / 2));
    s = Math.round(s);
    if (fixed.some((f) => s < f.end && s + width > f.start)) return false;
    fixed.push({ start: s, end: s + width, kind, label });
    return true;
  };

  const winOnRun = openings.filter((o) => o.op.kind === 'window' && cg.wallId === o.wall.id).map((o) => ({ c: along(o.center), w: o.op.width })).filter((o) => o.c > 12 && o.c < L - 12);
  const fx = fixtures.filter((f) => inRun(f.center));
  const has = (k: string) => fx.find((f) => f.fx.kind === k);

  if (tier === 'base' || tier === 'island') {
    const sink = has('kitchen-sink') ?? has('sink');
    let sinkAt: number | null = null;
    if (sink) sinkAt = along(sink.center);
    else if (isKitchen && winOnRun.length && tier === 'base') sinkAt = winOnRun[0].c;
    if (sinkAt !== null && place(sinkAt, 36, 'sink', 'SB36')) {
      const s = fixed[fixed.length - 1];
      const dw = has('dishwasher');
      if (dw) place(along(dw.center), 24, 'dishwasher', 'DW');
      else if (isKitchen) {
        if (!place(s.end + 12, 24, 'dishwasher', 'DW')) place(s.start - 12, 24, 'dishwasher', 'DW');
      }
    } else {
      const dw = has('dishwasher');
      if (dw) place(along(dw.center), 24, 'dishwasher', 'DW');
    }
    const rng = has('range') ?? has('cooktop');
    if (rng) place(along(rng.center), rng.fx.kind === 'range' ? 30 : 36, rng.fx.kind === 'range' ? 'range' : 'drawers', rng.fx.kind === 'range' ? 'RANGE' : 'CT');
    const fr = has('refrigerator');
    if (fr) place(along(fr.center), 36, 'refrigerator', 'REF');
    if ((cg as CabinetGeom & { corner?: boolean }).corner) {
      // corner unit at the end that meets the other run
      place(L - 18, 36, 'corner', 'BC36');
    }
  } else if (tier === 'upper') {
    for (const w of winOnRun) place(w.c, w.w + 6, 'open', '');
    const rng = has('range') ?? has('cooktop');
    if (rng) place(along(rng.center), 30, 'open', 'HOOD');
    const fr = has('refrigerator');
    if (fr) place(along(fr.center), 36, 'door', 'W3615');
  } else if (tier === 'vanity') {
    const n = L >= 60 ? 2 : 1;
    for (let i = 0; i < n; i++) place((L * (i + 0.5)) / n, Math.min(30, L / n), 'sink', 'VSB');
  }

  fixed.sort((a, b) => a.start - b.start);
  const units: CabinetUnit[] = [];
  let cur = 0;
  const gapKind: CabinetUnitKind = tier === 'tall' ? 'pantry' : tier === 'vanity' ? 'drawers' : 'door';
  for (const f of fixed) {
    units.push(...fillGap(f.start - cur, gapKind, cur === 0));
    units.push({ kind: f.kind, width: f.end - f.start, label: f.label });
    cur = f.end;
  }
  units.push(...fillGap(L - cur, gapKind, false));
  // drawer base next to a range
  for (let i = 0; i < units.length; i++)
    if (units[i].kind === 'range') {
      if (units[i - 1]?.kind === 'door' && units[i - 1].width <= 24) units[i - 1].kind = 'drawers';
      if (units[i + 1]?.kind === 'door' && units[i + 1].width <= 24) units[i + 1].kind = 'drawers';
    }
  return units.filter((u) => u.width > 0.05);
}

export function unitCode(u: CabinetUnit, tier: string): string {
  if (u.label) return u.label;
  const w = Math.round(u.width);
  switch (u.kind) {
    case 'filler':
      return 'F';
    case 'drawers':
      return `${tier === 'vanity' ? 'VD' : 'DB'}${w}`;
    case 'sink':
      return `SB${w}`;
    case 'corner':
      return `BC${w}`;
    case 'pantry':
      return `TP${w}`;
    case 'open':
      return '';
    default:
      return tier === 'upper' ? `W${w}30` : tier === 'tall' ? `T${w}` : tier === 'vanity' ? `V${w}` : `B${w}`;
  }
}

export { dist };
