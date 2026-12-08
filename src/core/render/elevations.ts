// Exterior elevations generated from the stacked floor plans, and interior cabinet elevations
// generated from cabinet runs. Elevation frame: x = horizontal (viewer's right), y = -height.
import type { Project, Drawing, Pt, CabinetUnit, Opening } from '../types';
import type { PlanDerived, CabinetGeom, WallGeom } from '../plan';
import { add, sub, mul, dot, lerp, norm, pointInPolygon, bbox, dist } from '../geometry';
import { formatFtIn } from '../units';
import { CAB, unitCode } from '../rules/cabinets';
import { LW, textWidth, type Painter, type Fill } from './painter';
import { drawDimLine } from './plan';
import { floorElevations, floorOffset } from '../project';

export interface ElevView {
  title: string;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  draw: (p: Painter) => void;
}

const VIEWS = [
  { key: 'front', title: 'FRONT ELEVATION', f: { x: 0, y: -1 } },
  { key: 'right', title: 'RIGHT ELEVATION', f: { x: -1, y: 0 } },
  { key: 'rear', title: 'REAR ELEVATION', f: { x: 0, y: 1 } },
  { key: 'left', title: 'LEFT ELEVATION', f: { x: 1, y: 0 } },
] as const;

interface Face {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  depth: number;
  fill: Fill;
  openings: { x0: number; x1: number; z0: number; z1: number; op: Opening }[];
}

// ----------------------------------------------------------------- exterior

export function exteriorElevations(project: Project, floors: Drawing[], solved: Map<string, PlanDerived>): ElevView[] {
  const fl = floors.filter((f) => solved.get(f.id)?.footprints.length);
  if (!fl.length) return [];
  const zOf = floorElevations(fl);
  const views: ElevView[] = [];
  for (const v of VIEWS) {
    const f = v.f;
    const u = { x: -f.y, y: f.x }; // viewer's right in plan
    const faces: Face[] = [];
    const roofs: { pts: Pt[]; depth: number }[] = [];
    const levels: { name: string; z: number; plate: number }[] = [];
    let minX = Infinity,
      maxX = -Infinity,
      maxZ = 0;
    fl.forEach((fd, i) => {
      const d = solved.get(fd.id)!;
      const off = floorOffset(fl, solved, fd);
      const z0 = zOf.get(fd.id)!;
      const ceil = fd.level?.ceilingHeight ?? 96;
      const top = i < fl.length - 1 ? ceil + (fd.level?.floorFraming ?? 11.875) : ceil;
      levels.push({ name: fd.name, z: z0, plate: z0 + ceil });
      const P = (q: Pt) => add(q, off);
      for (const fp of d.footprints) {
        for (let j = 0; j < fp.length; j++) {
          const a = P(fp[j]),
            b = P(fp[(j + 1) % fp.length]);
          const e = sub(b, a);
          const L = Math.hypot(e.x, e.y);
          if (L < 1) continue;
          const dir = { x: e.x / L, y: e.y / L };
          let n = { x: dir.y, y: -dir.x };
          const m = lerp(a, b, 0.5);
          if (pointInPolygon(sub(add(m, mul(n, 1)), off), fp)) n = mul(n, -1);
          if (dot(n, f) > -0.5) continue; // not facing the viewer
          const wg = wallForEdge(d, sub(m, off), n);
          const fill: Fill = wg?.type.layers.some((l) => l.material === 'brick') ? 'brick-elev' : wg?.type.layers.some((l) => l.material === 'siding') ? 'siding' : 'white';
          const xa = dot(a, u),
            xb = dot(b, u);
          const face: Face = { x0: Math.min(xa, xb), x1: Math.max(xa, xb), z0, z1: z0 + top, depth: dot(m, f), fill, openings: [] };
          // openings on walls of this edge
          for (const og of d.openings.values()) {
            if (!og.wall.exterior || og.wall.outsideSign === 0) continue;
            const on = mul(og.wall.normal, og.wall.outsideSign);
            if (dot(on, n) < 0.9) continue;
            const facePt = P(add(og.center, mul(on, og.wall.thickness / 2)));
            if (Math.abs(dot(sub(facePt, m), n)) > 2) continue;
            const ox = dot(facePt, u);
            if (ox < face.x0 - 1 || ox > face.x1 + 1) continue;
            const w = og.op.width;
            const zb = z0 + (og.op.kind === 'window' ? og.op.sill : 0);
            face.openings.push({ x0: ox - w / 2, x1: ox + w / 2, z0: zb, z1: zb + og.op.height, op: og.op });
          }
          faces.push(face);
          minX = Math.min(minX, face.x0);
          maxX = Math.max(maxX, face.x1);
          maxZ = Math.max(maxZ, face.z1);
        }
      }
      // schematic hip roof over this floor's footprint (6:12, 12" overhang)
      const pts = d.footprints.flat().map(P);
      const bu = pts.map((q) => dot(q, u)),
        bf = pts.map((q) => dot(q, f));
      const W = Math.max(...bu) - Math.min(...bu),
        D = Math.max(...bf) - Math.min(...bf);
      const oh = 12;
      const pitch = 6 / 12;
      const eave = z0 + ceil;
      const ridgeH = (Math.min(W, D) / 2 + oh) * pitch;
      const x0 = Math.min(...bu) - oh,
        x1 = Math.max(...bu) + oh;
      const inset = W >= D ? D / 2 + oh : W / 2 + oh;
      const r0 = x0 + Math.min(inset, (x1 - x0) / 2),
        r1 = x1 - Math.min(inset, (x1 - x0) / 2);
      const roof = [
        { x: x0, y: -eave },
        { x: x1, y: -eave },
        { x: r1, y: -(eave + ridgeH) },
        { x: r0, y: -(eave + ridgeH) },
      ];
      if (i === fl.length - 1 || true) roofs.push({ pts: roof, depth: Math.min(...bf) - 1 });
      maxZ = Math.max(maxZ, eave + ridgeH);
      minX = Math.min(minX, x0);
      maxX = Math.max(maxX, x1);
    });
    if (!faces.length) continue;
    faces.sort((a, b) => b.depth - a.depth); // far first
    views.push({
      title: v.title,
      bounds: { minX: minX - 40, minY: -(maxZ + 18), maxX: maxX + 100, maxY: 24 },
      draw: (p) => {
        const k = p.k;
        // roofs of lower floors behind upper walls: draw roofs in floor order before upper faces
        const byLevel = (z: number) => faces.filter((fc) => fc.z0 === z);
        const zs = [...new Set(faces.map((fc) => fc.z0))].sort((a, b) => a - b);
        zs.forEach((z, i) => {
          for (const fc of byLevel(z)) drawFace(p, fc);
          const r = roofs[i];
          if (r) {
            p.poly(r.pts, true, { w: LW.medium, fill: 'white' });
            p.line(r.pts[0], { x: r.pts[0].x, y: r.pts[0].y + 8 }, { w: LW.light });
            p.line(r.pts[1], { x: r.pts[1].x, y: r.pts[1].y + 8 }, { w: LW.light });
            p.line({ x: r.pts[0].x, y: r.pts[0].y + 8 }, { x: r.pts[1].x, y: r.pts[1].y + 8 }, { w: LW.light });
          }
        });
        // grade
        p.line({ x: minX - 36, y: 0 }, { x: maxX + 36, y: 0 }, { w: LW.heavy * 1.4 });
        // level datums
        for (const lv of levels) {
          for (const [z, label] of [
            [lv.z, `${lv.name.toUpperCase()}\n${formatFtIn(lv.z)}`],
            [lv.plate, `PLATE\n${formatFtIn(lv.plate)}`],
          ] as const) {
            const y = -z;
            p.line({ x: minX - 24, y }, { x: maxX + 30, y }, { w: LW.fine, dash: 'center' });
            const c = { x: maxX + 42, y };
            p.circle(c, 0.06 * k, { w: LW.light, fill: 'white' });
            p.shape([[c, { x: c.x + 0.06 * k, y }, { x: c.x, y: y - 0.06 * k }]], { fill: 'black' });
            p.text({ x: c.x + 0.1 * k, y: y - 0.02 * k }, label, { size: 0.08, baseline: 'bottom' });
          }
        }
        p.text({ x: (minX + maxX) / 2, y: -(maxZ + 6) }, 'ROOF SHOWN SCHEMATIC — VERIFY', { size: 0.07, anchor: 'middle', baseline: 'bottom', color: '#666' });
      },
    });
  }
  return views;
}

function wallForEdge(d: PlanDerived, m: Pt, n: Pt): WallGeom | undefined {
  let best: { w: WallGeom; dd: number } | undefined;
  for (const wg of d.walls.values()) {
    if (!wg.exterior || wg.outsideSign === 0) continue;
    const on = mul(wg.normal, wg.outsideSign);
    if (dot(on, n) < 0.9) continue;
    const a = add(wg.a, mul(on, wg.thickness / 2)),
      b = add(wg.b, mul(on, wg.thickness / 2));
    const t = dot(sub(m, a), wg.dir);
    if (t < -wg.thickness - 1 || t > wg.length + wg.thickness + 1) continue;
    const dd = Math.abs(dot(sub(m, a), on));
    if (!best || dd < best.dd) best = { w: wg, dd };
    void b;
  }
  return best && best.dd < 3 ? best.w : undefined;
}

function drawFace(p: Painter, fc: Face) {
  const R = (x0: number, z0: number, x1: number, z1: number): Pt[] => [
    { x: x0, y: -z0 },
    { x: x1, y: -z0 },
    { x: x1, y: -z1 },
    { x: x0, y: -z1 },
  ];
  p.poly(R(fc.x0, fc.z0, fc.x1, fc.z1), true, { w: LW.medium, fill: fc.fill });
  for (const o of fc.openings) {
    const trim = 3.5;
    p.poly(R(o.x0 - trim, o.z0 - (o.op.kind === 'window' ? 2 : 0), o.x1 + trim, o.z1 + trim), true, { w: LW.light, fill: 'white' });
    p.poly(R(o.x0, o.z0, o.x1, o.z1), true, { w: LW.light, fill: o.op.kind === 'window' ? 'glass' : 'white' });
    const midX = (o.x0 + o.x1) / 2,
      midZ = (o.z0 + o.z1) / 2;
    const st = o.op.style;
    if (o.op.kind === 'window') {
      if (st === 'double-hung' || st === 'single-hung') p.line({ x: o.x0, y: -midZ }, { x: o.x1, y: -midZ }, { w: LW.light });
      if (st === 'slider') p.line({ x: midX, y: -o.z0 }, { x: midX, y: -o.z1 }, { w: LW.light });
      if (st === 'casement') p.poly([{ x: o.x1, y: -o.z0 }, { x: o.x0, y: -midZ }, { x: o.x1, y: -o.z1 }], false, { w: LW.fine, dash: 'dashed' });
      if (st === 'awning') p.poly([{ x: o.x0, y: -o.z0 }, { x: midX, y: -o.z1 }, { x: o.x1, y: -o.z0 }], false, { w: LW.fine, dash: 'dashed' });
      p.line({ x: o.x0 - 5, y: -(o.z0 - 2) }, { x: o.x1 + 5, y: -(o.z0 - 2) }, { w: LW.medium });
    } else {
      if (st === 'garage') for (let z = o.z0 + o.op.height / 4; z < o.z1 - 1; z += o.op.height / 4) p.line({ x: o.x0, y: -z }, { x: o.x1, y: -z }, { w: LW.fine });
      else if (st === 'double' || st === 'sliding') p.line({ x: midX, y: -o.z0 }, { x: midX, y: -o.z1 }, { w: LW.light });
      else {
        const w = o.x1 - o.x0;
        p.poly(R(o.x0 + w * 0.18, o.z0 + 8, o.x1 - w * 0.18, midZ - 4), true, { w: LW.fine });
        p.poly(R(o.x0 + w * 0.18, midZ + 4, o.x1 - w * 0.18, o.z1 - 8), true, { w: LW.fine });
      }
    }
  }
}

// ----------------------------------------------------------------- interior (cabinet) elevations

export function interiorElevations(project: Project, drawing: Drawing, d: PlanDerived): ElevView[] {
  const runs = [...d.cabinets.values()];
  const views: ElevView[] = [];
  const used = new Set<string>();
  const ceiling = drawing.level?.ceilingHeight ?? 96;
  const mains = runs.filter((c) => c.run.tier !== 'upper' && c.run.tier !== 'island' && c.length > 12);
  const uppersFor = (cg: CabinetGeom) =>
    runs.filter((o) => o.run.tier === 'upper' && !used.has(o.id) && dot(o.out, cg.out) > 0.95 && Math.abs(dot(sub(o.a, cg.a), cg.out)) < 6);
  const groups: { main: CabinetGeom[]; uppers: CabinetGeom[] }[] = [];
  for (const cg of mains) {
    // merge collinear runs that face the same way into one elevation
    const g = groups.find((gr) => dot(gr.main[0].out, cg.out) > 0.95 && Math.abs(dot(sub(gr.main[0].a, cg.a), cg.out)) < 6);
    if (g) g.main.push(cg);
    else groups.push({ main: [cg], uppers: [] });
  }
  for (const g of groups) {
    for (const cg of g.main)
      for (const u of uppersFor(cg)) {
        used.add(u.id);
        g.uppers.push(u);
      }
  }
  for (const u of runs.filter((o) => o.run.tier === 'upper' && !used.has(o.id))) groups.push({ main: [], uppers: [u] });

  let n = 0;
  for (const g of groups) {
    const ref = g.main[0] ?? g.uppers[0];
    const f = mul(ref.out, -1);
    const uu = { x: -f.y, y: f.x };
    const span = (cg: CabinetGeom) => {
      const a = dot(cg.a, uu),
        b = dot(cg.b, uu);
      return { s0: Math.min(a, b), s1: Math.max(a, b), rev: b < a };
    };
    const all = [...g.main, ...g.uppers];
    const s0 = Math.min(...all.map((c) => span(c).s0)),
      s1 = Math.max(...all.map((c) => span(c).s1));
    const room = d.rooms.find((r) => pointInPolygon(add(lerp(ref.a, ref.b, 0.5), mul(ref.out, ref.depth + 6)), r.poly));
    const windows = [...d.openings.values()].filter((og) => {
      if (og.op.kind !== 'window' && og.op.style !== 'swing') return false;
      if (Math.abs(dot(og.wall.normal, ref.out)) < 0.95) return false;
      const face = Math.abs(dot(sub(og.center, ref.a), ref.out));
      const x = dot(og.center, uu);
      return face < og.wall.thickness / 2 + 3 && x > s0 - og.op.width / 2 && x < s1 + og.op.width / 2;
    });
    n++;
    const title = `${(room?.name || drawing.name).toUpperCase()} ELEVATION ${n}`;
    views.push({
      title,
      bounds: { minX: s0 - 30, minY: -(ceiling + 18), maxX: s1 + 60, maxY: 40 },
      draw: (p) => {
        const k = p.k;
        p.line({ x: s0 - 12, y: 0 }, { x: s1 + 12, y: 0 }, { w: LW.heavy });
        p.line({ x: s0 - 12, y: -ceiling }, { x: s1 + 12, y: -ceiling }, { w: LW.medium });
        p.line({ x: s0, y: 0 }, { x: s0, y: -ceiling }, { w: LW.fine, dash: 'center' });
        p.line({ x: s1, y: 0 }, { x: s1, y: -ceiling }, { w: LW.fine, dash: 'center' });
        for (const og of windows) {
          const x = dot(og.center, uu);
          const w = og.op.width;
          const z0 = og.op.kind === 'window' ? og.op.sill : 0;
          p.poly([{ x: x - w / 2, y: -z0 }, { x: x + w / 2, y: -z0 }, { x: x + w / 2, y: -(z0 + og.op.height) }, { x: x - w / 2, y: -(z0 + og.op.height) }], true, { w: LW.light, dash: 'hidden' });
          p.text({ x, y: -(z0 + og.op.height / 2) }, og.op.kind === 'window' ? `WINDOW ${og.op.mark}` : `DOOR ${og.op.mark}`, { size: 0.06, anchor: 'middle', baseline: 'middle', color: '#666' });
        }
        const chain: number[] = [];
        for (const cg of [...g.main, ...g.uppers]) {
          const sp = span(cg);
          const tier = cg.run.tier;
          let x = sp.rev ? sp.s1 : sp.s0;
          const sign = sp.rev ? -1 : 1;
          const isUpper = tier === 'upper';
          if (!isUpper) chain.push(x);
          for (const unit of cg.units) {
            const xa = sign > 0 ? x : x - unit.width,
              xb = sign > 0 ? x + unit.width : x;
            drawUnit(p, unit, tier, xa, xb, k);
            x += sign * unit.width;
            if (!isUpper) chain.push(x);
          }
          if (tier === 'base' || tier === 'vanity') {
            const top = tier === 'vanity' ? CAB.vanityHeight : CAB.baseHeight;
            const segs = counterSegments(cg.units, sp, sign);
            for (const [a, b] of segs) p.poly([{ x: a - 1, y: -top }, { x: b + 1, y: -top }, { x: b + 1, y: -(top + CAB.counter) }, { x: a - 1, y: -(top + CAB.counter) }], true, { w: LW.light, fill: 'light' });
          }
        }
        // width chain below the floor
        const xs = [...new Set(chain.map((v) => Math.round(v * 8) / 8))].sort((a, b) => a - b);
        for (let i = 0; i < xs.length - 1; i++) drawDimLine(p, { x: xs[i], y: 0.35 * k }, { x: xs[i + 1], y: 0.35 * k }, 'x', formatFtIn(xs[i + 1] - xs[i]), k, 1, undefined, 0.08 * k);
        if (xs.length > 2) drawDimLine(p, { x: xs[0], y: 0.65 * k }, { x: xs[xs.length - 1], y: 0.65 * k }, 'x', formatFtIn(xs[xs.length - 1] - xs[0]), k, 1, undefined, 0.08 * k);
        // heights on the right
        const hz = [0, CAB.toeKick, g.main.some((c) => c.run.tier === 'vanity') ? CAB.vanityHeight + CAB.counter : CAB.baseHeight + CAB.counter];
        if (g.uppers.length) hz.push(CAB.upperBottom, CAB.upperBottom + CAB.upperHeight);
        if (g.main.some((c) => c.run.tier === 'tall')) hz.push(CAB.tallHeight);
        hz.push(ceiling);
        const zs = [...new Set(hz)].sort((a, b) => a - b);
        const xr = s1 + 0.45 * k;
        for (let i = 0; i < zs.length - 1; i++) drawDimLine(p, { x: xr, y: -zs[i + 1] }, { x: xr, y: -zs[i] }, 'y', formatFtIn(zs[i + 1] - zs[i]), k, 1, undefined, s1 + 0.08 * k);
      },
    });
  }
  return views;
}

function counterSegments(units: CabinetUnit[], sp: { s0: number; s1: number }, sign: number): [number, number][] {
  const segs: [number, number][] = [];
  let x = sign > 0 ? sp.s0 : sp.s1;
  let cur: [number, number] | null = null;
  for (const u of units) {
    const xa = sign > 0 ? x : x - u.width,
      xb = sign > 0 ? x + u.width : x;
    x += sign * u.width;
    const breaks = u.kind === 'range' || u.kind === 'refrigerator';
    if (breaks) {
      if (cur) segs.push(cur);
      cur = null;
      continue;
    }
    if (!cur) cur = [xa, xb];
    else cur = [Math.min(cur[0], xa), Math.max(cur[1], xb)];
  }
  if (cur) segs.push(cur);
  return segs;
}

function drawUnit(p: Painter, u: CabinetUnit, tier: string, x0: number, x1: number, k: number) {
  const R = (a: number, z0: number, b: number, z1: number): Pt[] => [
    { x: a, y: -z0 },
    { x: b, y: -z0 },
    { x: b, y: -z1 },
    { x: a, y: -z1 },
  ];
  const w = x1 - x0;
  const S = { w: LW.light, fill: 'white' as Fill };
  const s2 = { w: LW.fine };
  const handle = (x: number, z0: number, z1: number) => p.line({ x, y: -z0 }, { x, y: -z1 }, { w: LW.medium });
  const doors = (z0: number, z1: number, a = x0, b = x1) => {
    const ww = b - a;
    if (ww >= 24) {
      const m = (a + b) / 2;
      p.poly(R(a + 0.5, z0, m - 0.25, z1), true, s2);
      p.poly(R(m + 0.25, z0, b - 0.5, z1), true, s2);
      handle(m - 1.5, z1 - 2, z1 - 6);
      handle(m + 1.5, z1 - 2, z1 - 6);
    } else {
      p.poly(R(a + 0.5, z0, b - 0.5, z1), true, s2);
      handle(b - 2, z1 - 2, z1 - 6);
    }
  };
  const label = (z: number) => {
    const code = unitCode(u, tier);
    if (code && w >= 9) p.text({ x: (x0 + x1) / 2, y: -z }, code, { size: 0.06, anchor: 'middle', baseline: 'middle', color: '#333' });
  };
  if (tier === 'upper') {
    const z0 = CAB.upperBottom,
      z1 = CAB.upperBottom + CAB.upperHeight;
    p.poly(R(x0, z0, x1, z1), true, S);
    if (u.kind === 'open') for (let z = z0 + 10; z < z1; z += 10) p.line({ x: x0, y: -z }, { x: x1, y: -z }, s2);
    else if (u.kind !== 'filler') {
      // door bottoms flipped: handles near the bottom
      const ww = x1 - x0;
      if (ww >= 24) {
        const m = (x0 + x1) / 2;
        p.poly(R(x0 + 0.5, z0, m - 0.25, z1), true, s2);
        p.poly(R(m + 0.25, z0, x1 - 0.5, z1), true, s2);
      } else p.poly(R(x0 + 0.5, z0, x1 - 0.5, z1), true, s2);
    }
    label(z1 - 4);
    return;
  }
  if (tier === 'tall' || u.kind === 'pantry') {
    p.poly(R(x0, 0, x1, CAB.tallHeight), true, S);
    p.poly(R(x0, 0, x1, CAB.toeKick), true, { w: LW.fine, fill: 'light' });
    doors(CAB.toeKick, 48);
    doors(48.5, CAB.tallHeight - 0.5);
    label(CAB.tallHeight - 6);
    return;
  }
  const top = tier === 'vanity' ? CAB.vanityHeight : CAB.baseHeight;
  switch (u.kind) {
    case 'refrigerator':
      p.poly(R(x0, 0, x1, 70), true, S);
      p.line({ x: x0 + w * 0.5, y: -4 }, { x: x0 + w * 0.5, y: -68 }, s2);
      p.text({ x: (x0 + x1) / 2, y: -40 }, 'REF', { size: 0.07, anchor: 'middle', baseline: 'middle' });
      p.poly(R(x0, 72, x1, CAB.tallHeight), true, S);
      return;
    case 'range':
      p.poly(R(x0 + 0.25, 0, x1 - 0.25, 36), true, S);
      p.poly(R(x0 + 2, 6, x1 - 2, 26), true, s2);
      p.poly(R(x0 + 6, 12, x1 - 6, 22), true, { w: LW.fine, fill: 'glass' });
      p.line({ x: x0 + 3, y: -29 }, { x: x1 - 3, y: -29 }, { w: LW.medium });
      p.text({ x: (x0 + x1) / 2, y: -32.5 }, 'RANGE', { size: 0.05, anchor: 'middle', baseline: 'middle' });
      return;
    case 'dishwasher':
      p.poly(R(x0, 0, x1, top), true, S);
      p.poly(R(x0 + 0.5, CAB.toeKick, x1 - 0.5, top - 0.5), true, s2);
      p.line({ x: x0 + 3, y: -(top - 4) }, { x: x1 - 3, y: -(top - 4) }, { w: LW.medium });
      p.text({ x: (x0 + x1) / 2, y: -top / 2 }, 'DW', { size: 0.07, anchor: 'middle', baseline: 'middle' });
      return;
  }
  p.poly(R(x0, 0, x1, top), true, S);
  p.poly(R(x0 + 0.01, 0, x1 - 0.01, CAB.toeKick), true, { w: LW.fine, fill: 'light' });
  const z0 = CAB.toeKick + 0.5;
  switch (u.kind) {
    case 'drawers': {
      const n = top - z0 > 28 ? 4 : 3;
      const h = (top - z0) / n;
      for (let i = 0; i < n; i++) {
        p.poly(R(x0 + 0.5, z0 + i * h + 0.25, x1 - 0.5, z0 + (i + 1) * h - 0.25), true, s2);
        p.line({ x: (x0 + x1) / 2 - 2, y: -(z0 + (i + 0.6) * h) }, { x: (x0 + x1) / 2 + 2, y: -(z0 + (i + 0.6) * h) }, { w: LW.medium });
      }
      break;
    }
    case 'sink':
      p.poly(R(x0 + 0.5, top - 6.5, x1 - 0.5, top - 0.5), true, s2);
      doors(z0, top - 7);
      break;
    case 'filler':
      break;
    case 'open':
      for (let z = z0 + 10; z < top; z += 10) p.line({ x: x0, y: -z }, { x: x1, y: -z }, s2);
      break;
    default:
      if (tier === 'vanity' || w < 12) doors(z0, top - 0.5);
      else {
        p.poly(R(x0 + 0.5, top - 6.5, x1 - 0.5, top - 0.5), true, s2);
        p.line({ x: (x0 + x1) / 2 - 2, y: -(top - 3.5) }, { x: (x0 + x1) / 2 + 2, y: -(top - 3.5) }, { w: LW.medium });
        doors(z0, top - 7);
      }
  }
  label(top / 2 + 4);
  void k;
}

export { textWidth, dist, norm, bbox };
