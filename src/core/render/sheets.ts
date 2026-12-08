// Sheet set: picks scales, packs views onto sheets, draws the title block, cover, schedules,
// wall types and the issues list. Output is one SVG string per sheet (paper inches).
import type { Project, Drawing, Flag, SheetSize } from '../types';
import type { PlanDerived } from '../plan';
import type { DetailDerived } from '../detail';
import { solveAll, type Solved } from '../project';
import { SvgPainter, LW, textWidth, type Fill } from './painter';
import { renderPlan, planExtents, SHEET_OPTS } from './plan';
import { exteriorElevations, interiorElevations, type ElevView } from './elevations';
import { renderDetail } from './detail';
import { formatFtIn, formatInches, formatArea } from '../units';
import { unitCode } from '../rules/cabinets';
import { FIXTURE_LABELS, wallThickness, PLUMBING, APPLIANCES } from '../defaults';

export const SHEET_DIMS: Record<SheetSize, [number, number]> = { ARCH_D: [36, 24], ARCH_C: [24, 18], TABLOID: [17, 11], LETTER: [11, 8.5] };

export interface View {
  title: string;
  scale?: number; // paper inches per model inch
  w: number; // paper inches including the title strip
  h: number;
  draw: (p: SvgPainter, x: number, y: number) => void;
}

export interface Sheet {
  number: string;
  title: string;
  views: View[];
  cover?: boolean;
}

export interface SheetOptions {
  includeIssues: boolean;
  include3d: boolean;
}

const TITLE_H = 0.55;
const GAP = 0.6;

export function scaleLabel(s: number): string {
  const perFoot = s * 12; // paper inches per foot
  if (perFoot >= 12) return 'FULL SIZE';
  const frac = (v: number) => {
    const whole = Math.floor(v + 1e-9);
    const rem = v - whole;
    for (const den of [2, 4, 8, 16, 32, 64]) {
      const num = Math.round(rem * den);
      if (Math.abs(num / den - rem) < 1e-6) return num === 0 ? `${whole}` : whole ? `${whole} ${num / gcd(num, den)}/${den / gcd(num, den)}` : `${num / gcd(num, den)}/${den / gcd(num, den)}`;
    }
    return v.toFixed(3);
  };
  return `${frac(perFoot)}" = 1'-0"`;
}
function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

function layoutArea(project: Project) {
  const [W, H] = SHEET_DIMS[project.settings.sheetSize];
  const tb = W >= 24 ? 3 : 2;
  return { W, H, tb, x: 0.75, y: 0.75, w: W - tb - 0.5 - 1.0, h: H - 1.5 };
}

// ------------------------------------------------------------------ views

function viewTitle(p: SvgPainter, x: number, y: number, w: number, n: string, title: string, scale?: number) {
  const ty = y + 0.12;
  p.circle({ x: x + 0.2, y: ty + 0.17 }, 0.17, { w: LW.medium, fill: 'white' });
  p.line({ x: x + 0.03, y: ty + 0.17 }, { x: x + 0.37, y: ty + 0.17 }, { w: LW.fine });
  p.text({ x: x + 0.2, y: ty + 0.14 }, n, { size: 0.1, anchor: 'middle', baseline: 'bottom', weight: 'bold' });
  p.text({ x: x + 0.5, y: ty + 0.15 }, title, { size: 0.16, weight: 'bold', baseline: 'bottom' });
  p.line({ x: x + 0.5, y: ty + 0.2 }, { x: x + Math.max(2.5, Math.min(w, 0.6 + textWidth(title, 0.16) + 0.2)), y: ty + 0.2 }, { w: LW.medium });
  if (scale) p.text({ x: x + 0.5, y: ty + 0.36 }, `SCALE: ${scaleLabel(scale)}`, { size: 0.08 });
}

function northArrow(p: SvgPainter, x: number, y: number) {
  p.circle({ x, y }, 0.22, { w: LW.light, fill: 'white' });
  p.shape([[{ x, y: y - 0.3 }, { x: x + 0.1, y: y + 0.12 }, { x, y: y + 0.04 }]], { fill: 'black' });
  p.poly([{ x, y: y - 0.3 }, { x: x - 0.1, y: y + 0.12 }, { x, y: y + 0.04 }], true, { w: LW.fine, fill: 'white' });
  p.text({ x, y: y - 0.34 }, 'N', { size: 0.12, anchor: 'middle', baseline: 'bottom', weight: 'bold' });
}

function planView(project: Project, dw: Drawing, d: PlanDerived, area: { w: number; h: number }, candidates: number[]): View {
  const detail = project.settings.detailLevel;
  let pick = candidates[candidates.length - 1];
  let ext = planExtents(d, 1 / pick, true);
  for (const s of candidates) {
    const e = planExtents(d, 1 / s, true);
    if (e.w * s <= area.w && e.h * s + TITLE_H <= area.h) {
      pick = s;
      ext = e;
      break;
    }
  }
  const s = dw.scaleOverride ?? pick;
  if (s !== pick) ext = planExtents(d, 1 / s, true);
  const title = dw.kind === 'site-plan' ? `${dw.name.toUpperCase()}` : /plan$/i.test(dw.name) ? dw.name.toUpperCase() : `${dw.name.toUpperCase()} PLAN`;
  return {
    title,
    scale: s,
    w: Math.max(ext.w * s, 3),
    h: ext.h * s + TITLE_H,
    draw: (p, x, y) => {
      p.push(x - ext.minX * s, y - ext.minY * s, s);
      renderPlan(p, project, dw, d, SHEET_OPTS(detail));
      p.pop();
      if (dw.kind !== 'enlarged-plan') northArrow(p, x + ext.w * s - 0.4, y + ext.h * s + 0.05);
    },
  };
}

function elevView(v: ElevView, scale: number): View {
  const b = v.bounds;
  const w = (b.maxX - b.minX) * scale,
    h = (b.maxY - b.minY) * scale;
  return {
    title: v.title,
    scale,
    w,
    h: h + TITLE_H,
    draw: (p, x, y) => {
      p.push(x - b.minX * scale, y - b.minY * scale, scale);
      v.draw(p);
      p.pop();
    },
  };
}

function fitScale(wModel: number, hModel: number, area: { w: number; h: number }, candidates: number[]): number {
  for (const s of candidates) if (wModel * s <= area.w && hModel * s + TITLE_H <= area.h) return s;
  return candidates[candidates.length - 1];
}

function detailView(dw: Drawing, dd: DetailDerived, area: { w: number; h: number }): View {
  const cands = [1 / 4, 1 / 8, 1 / 12, 1 / 16, 1 / 24, 1 / 48];
  const b = dd.bounds;
  let s = dw.scaleOverride ?? cands[cands.length - 1];
  let pad = 0.8 / s;
  if (!dw.scaleOverride)
    for (const c of cands) {
      const pd = 0.8 / c;
      if ((b.w + 2 * pd) * c <= Math.min(area.w, area.w * 0.95) && (b.h + 2 * pd) * c + TITLE_H <= area.h * 0.95) {
        s = c;
        break;
      }
    }
  pad = 0.8 / s;
  return {
    title: dw.name.toUpperCase(),
    scale: s,
    w: (b.w + 2 * pad) * s,
    h: (b.h + 2 * pad) * s + TITLE_H,
    draw: (p, x, y) => {
      p.push(x - (b.minX - pad) * s, y - (b.minY - pad) * s, s);
      renderDetail(p, dw, dd);
      p.pop();
    },
  };
}

// ------------------------------------------------------------------ tables

interface Table {
  title: string;
  cols: { h: string; w: number }[];
  rows: string[][];
}

const ROW_H = 0.22;

function tableView(t: Table): View {
  const w = t.cols.reduce((s, c) => s + c.w, 0);
  const h = 0.35 + 0.3 + t.rows.length * ROW_H;
  return {
    title: '',
    w,
    h: h + 0.1,
    draw: (p, x, y) => {
      p.text({ x, y: y + 0.25 }, t.title, { size: 0.15, weight: 'bold' });
      let yy = y + 0.35;
      p.poly([{ x, y: yy }, { x: x + w, y: yy }, { x: x + w, y: yy + 0.3 + t.rows.length * ROW_H }, { x, y: yy + 0.3 + t.rows.length * ROW_H }], true, { w: LW.medium });
      p.shape([[{ x, y: yy }, { x: x + w, y: yy }, { x: x + w, y: yy + 0.3 }, { x, y: yy + 0.3 }]], { fill: 'light', w: LW.light });
      let cx = x;
      for (const c of t.cols) {
        p.text({ x: cx + 0.06, y: yy + 0.2 }, c.h, { size: 0.08, weight: 'bold' });
        cx += c.w;
        p.line({ x: cx, y: yy }, { x: cx, y: yy + 0.3 + t.rows.length * ROW_H }, { w: LW.fine });
      }
      yy += 0.3;
      for (const r of t.rows) {
        cx = x;
        r.forEach((cell, i) => {
          const maxW = t.cols[i].w - 0.1;
          let txt = cell;
          while (txt.length > 3 && textWidth(txt, 0.085) > maxW) txt = txt.slice(0, -2) + '…';
          p.text({ x: cx + 0.06, y: yy + 0.155 }, txt, { size: 0.085 });
          cx += t.cols[i].w;
        });
        yy += ROW_H;
        p.line({ x, y: yy }, { x: x + w, y: yy }, { w: LW.hair });
      }
    },
  };
}

function splitTable(t: Table, maxRows: number): Table[] {
  if (t.rows.length <= maxRows) return [t];
  const out: Table[] = [];
  for (let i = 0; i < t.rows.length; i += maxRows) out.push({ ...t, title: `${t.title}${i ? ' (CONT.)' : ''}`, rows: t.rows.slice(i, i + maxRows) });
  return out;
}

function schedules(project: Project, solved: Solved): Table[] {
  const tables: Table[] = [];
  const plans = project.drawings.filter((d) => d.plan && solved.plans.has(d.id) && d.kind !== 'site-plan');
  const lvl = (d: Drawing) => d.name.toUpperCase();
  const doors: string[][] = [];
  const windows: string[][] = [];
  const rooms: string[][] = [];
  const cabs: string[][] = [];
  const fixtures: string[][] = [];
  const stairs: string[][] = [];
  for (const dw of plans) {
    const d = solved.plans.get(dw.id)!;
    const ogs = [...d.openings.values()].sort((a, b) => a.op.mark.localeCompare(b.op.mark, undefined, { numeric: true }));
    for (const og of ogs) {
      const o = og.op;
      if (o.kind === 'door')
        doors.push([o.mark, lvl(dw), og.roomName.toUpperCase(), formatFtIn(o.width), formatFtIn(o.height), o.style.toUpperCase(), og.wall.exterior ? 'EXTERIOR' : '']);
      else windows.push([o.mark, lvl(dw), og.roomName.toUpperCase(), formatFtIn(o.width), formatFtIn(o.height), formatFtIn(o.sill), formatFtIn(o.sill + o.height), o.style.toUpperCase()]);
    }
    if (dw.kind === 'floor-plan')
      for (const r of d.rooms) if (r.name) rooms.push([lvl(dw), r.name.toUpperCase(), formatArea(r.area), formatFtIn(r.ceilingHeight)]);
    for (const cg of d.cabinets.values()) {
      const room = d.rooms.find((r) => r.poly.length && pointIn(cg.poly[0], r.poly, cg));
      cabs.push([lvl(dw), (room?.name ?? '').toUpperCase(), cg.run.tier.toUpperCase(), formatFtIn(cg.length), cg.units.map((u) => unitCode(u, cg.run.tier)).filter(Boolean).join(', ')]);
    }
    for (const fg of d.fixtures.values()) {
      if (!PLUMBING.includes(fg.fx.kind) && !APPLIANCES.includes(fg.fx.kind)) continue;
      const room = d.rooms.find((r) => pointInPoly(fg.center, r.poly));
      fixtures.push([lvl(dw), (room?.name ?? '').toUpperCase(), (fg.fx.label ?? FIXTURE_LABELS[fg.fx.kind]).toUpperCase(), `${formatInches(fg.w)} x ${formatInches(fg.d)}`, PLUMBING.includes(fg.fx.kind) ? 'PLUMBING' : 'APPLIANCE']);
    }
    for (const sg of d.stairs.values()) {
      const c = sg.calc;
      stairs.push([lvl(dw), sg.st.goesDown ? 'DOWN' : 'UP', formatFtIn(c.totalRise), String(c.risers), formatInches(c.riserHeight, 16), String(c.treads), formatInches(c.treadDepth), formatFtIn(c.totalRun), formatFtIn(c.width)]);
    }
  }
  if (doors.length)
    tables.push({ title: 'DOOR SCHEDULE', cols: [{ h: 'MARK', w: 0.6 }, { h: 'LEVEL', w: 1.4 }, { h: 'ROOM', w: 1.5 }, { h: 'WIDTH', w: 0.8 }, { h: 'HEIGHT', w: 0.8 }, { h: 'TYPE', w: 1.2 }, { h: 'REMARKS', w: 1.0 }], rows: doors });
  if (windows.length)
    tables.push({ title: 'WINDOW SCHEDULE', cols: [{ h: 'MARK', w: 0.6 }, { h: 'LEVEL', w: 1.4 }, { h: 'ROOM', w: 1.5 }, { h: 'WIDTH', w: 0.8 }, { h: 'HEIGHT', w: 0.8 }, { h: 'SILL', w: 0.8 }, { h: 'HEAD', w: 0.8 }, { h: 'TYPE', w: 1.2 }], rows: windows });
  if (rooms.length) tables.push({ title: 'ROOM SCHEDULE', cols: [{ h: 'LEVEL', w: 1.4 }, { h: 'ROOM', w: 1.8 }, { h: 'AREA', w: 0.9 }, { h: 'CEILING', w: 0.9 }], rows: rooms });
  if (stairs.length)
    tables.push({ title: 'STAIR CALCULATIONS (2024 IRC R311.7)', cols: [{ h: 'LEVEL', w: 1.4 }, { h: 'DIR', w: 0.6 }, { h: 'RISE', w: 0.8 }, { h: 'RISERS', w: 0.7 }, { h: 'RISER HT', w: 0.8 }, { h: 'TREADS', w: 0.7 }, { h: 'TREAD', w: 0.7 }, { h: 'RUN', w: 0.8 }, { h: 'WIDTH', w: 0.8 }], rows: stairs });
  if (cabs.length) tables.push({ title: 'CABINET SCHEDULE', cols: [{ h: 'LEVEL', w: 1.4 }, { h: 'ROOM', w: 1.4 }, { h: 'TIER', w: 0.9 }, { h: 'LENGTH', w: 0.9 }, { h: 'UNITS', w: 4.2 }], rows: cabs });
  if (fixtures.length) tables.push({ title: 'PLUMBING FIXTURE & APPLIANCE SCHEDULE', cols: [{ h: 'LEVEL', w: 1.4 }, { h: 'ROOM', w: 1.5 }, { h: 'ITEM', w: 1.6 }, { h: 'SIZE', w: 1.4 }, { h: 'TYPE', w: 1.0 }], rows: fixtures });
  return tables;
}

function pointInPoly(p: { x: number; y: number }, poly: { x: number; y: number }[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}
function pointIn(_p: { x: number; y: number }, poly: { x: number; y: number }[], cg: { a: { x: number; y: number }; b: { x: number; y: number }; out: { x: number; y: number }; depth: number }) {
  const m = { x: (cg.a.x + cg.b.x) / 2 + cg.out.x * (cg.depth + 6), y: (cg.a.y + cg.b.y) / 2 + cg.out.y * (cg.depth + 6) };
  return pointInPoly(m, poly);
}

// ------------------------------------------------------------------ wall types

function wallTypeViews(project: Project, solved: Solved): View[] {
  const used = new Set<string>();
  for (const d of solved.plans.values()) for (const wg of d.walls.values()) if (wg.wall.kind === 'wall') used.add(wg.type.id);
  const types = project.wallTypes.filter((t) => used.has(t.id));
  const s = 1 / 4;
  return types.map((t) => {
    const T = wallThickness(t);
    const L = 14;
    const labelW = Math.max(...t.layers.map((l) => textWidth(l.label, 0.075))) + 0.2;
    const w = L * s + 0.4 + labelW;
    const h = Math.max(T * s + 0.9, 0.5 + t.layers.length * 0.17 + 0.3);
    return {
      title: '',
      w,
      h: h + 0.2,
      draw: (p, x, y) => {
        const top = y + 0.55;
        p.push(x, top, s);
        let off = 0;
        t.layers.forEach((l) => {
          const fill: Fill = l.material === 'brick' ? 'brick' : l.material === 'stud-insulated' ? 'insul' : l.material === 'sheathing' ? 'light' : l.material === 'concrete' ? 'concrete' : 'white';
          p.poly([{ x: 0, y: off }, { x: L, y: off }, { x: L, y: off + l.thickness }, { x: 0, y: off + l.thickness }], true, { w: LW.fine, fill });
          off += l.thickness;
        });
        p.poly([{ x: 0, y: 0 }, { x: L, y: 0 }, { x: L, y: T }, { x: 0, y: T }], true, { w: LW.heavy });
        // break lines
        p.pop();
        // tag + title
        const tx = x + 0.15,
          ty = y + 0.2;
        p.poly([{ x: tx, y: ty - 0.15 }, { x: tx + 0.15, y: ty }, { x: tx, y: ty + 0.15 }, { x: tx - 0.15, y: ty }], true, { w: LW.light, fill: 'white' });
        p.text({ x: tx, y: ty }, t.name, { size: 0.12, anchor: 'middle', baseline: 'middle', weight: 'bold' });
        p.text({ x: tx + 0.3, y: ty + 0.05 }, `${t.description.toUpperCase()} — ${formatInches(T)} TOTAL`, { size: 0.1, weight: 'bold' });
        // leaders
        let o2 = 0;
        const lx = x + L * s + 0.4;
        t.layers.forEach((l, i) => {
          const ly = top + (o2 + l.thickness / 2) * s;
          o2 += l.thickness;
          const labelY = top + 0.05 + i * 0.17;
          const px = x + (L * s) * (0.55 + 0.4 * (i / Math.max(1, t.layers.length - 1)));
          p.circle({ x: px, y: ly }, 0.015, { fill: 'black' });
          p.poly([{ x: px, y: ly }, { x: lx - 0.15, y: labelY }, { x: lx - 0.05, y: labelY }], false, { w: LW.hair });
          p.text({ x: lx, y: labelY + 0.03 }, `${l.label} (${formatInches(l.thickness, 16)})`, { size: 0.075 });
        });
      },
    };
  });
}

// ------------------------------------------------------------------ packing

function pack(views: View[], area: { w: number; h: number }): View[][] {
  const pages: View[][] = [];
  let page: View[] = [];
  let x = 0,
    y = 0,
    rowH = 0;
  for (const v of views) {
    if (x > 0 && x + v.w > area.w) {
      x = 0;
      y += rowH + GAP;
      rowH = 0;
    }
    if (page.length && y + v.h > area.h) {
      pages.push(page);
      page = [];
      x = 0;
      y = 0;
      rowH = 0;
    }
    (v as View & { _x?: number; _y?: number })._x = x;
    (v as View & { _x?: number; _y?: number })._y = y;
    page.push(v);
    x += v.w + GAP;
    rowH = Math.max(rowH, v.h);
  }
  if (page.length) pages.push(page);
  return pages;
}

// ------------------------------------------------------------------ sheet set

export function buildSheetSet(project: Project, opts: SheetOptions, solvedIn?: Solved): { sheets: Sheet[]; solved: Solved; flags: Flag[] } {
  const solved = solvedIn ?? solveAll(project);
  const area = layoutArea(project);
  const sheets: Sheet[] = [];
  const add = (prefix: string, title: string, views: View[], start = 1) => {
    if (!views.length) return;
    const pages = pack(views, area);
    pages.forEach((pg, i) => sheets.push({ number: `${prefix}.${start + i}`, title: pages.length > 1 ? `${title} (${i + 1} OF ${pages.length})` : title, views: pg }));
  };
  sheets.push({ number: 'A0.0', title: 'COVER SHEET', views: [], cover: true });

  const sites = project.drawings.filter((d) => d.kind === 'site-plan' && solved.plans.has(d.id));
  if (sites.length) add('A1', 'SITE PLAN', sites.map((d) => planView(project, d, solved.plans.get(d.id)!, area, [1 / 96, 1 / 120, 1 / 192, 1 / 240])), 0);
  const floors = solved.floors.filter((d) => solved.plans.has(d.id));
  floors.forEach((d, i) => {
    sheets.push({ number: `A1.${i + 1}`, title: `${d.name.toUpperCase()} PLAN`.replace(/PLAN PLAN$/, 'PLAN'), views: [planView(project, d, solved.plans.get(d.id)!, area, [1 / 48, 1 / 64, 1 / 96, 1 / 128, 1 / 192])] });
  });
  const enl = project.drawings.filter((d) => d.kind === 'enlarged-plan' && solved.plans.has(d.id));
  add('A1', 'ENLARGED PLANS', enl.map((d) => planView(project, d, solved.plans.get(d.id)!, area, [1 / 12, 1 / 16, 1 / 24, 1 / 32, 1 / 48])), floors.length + 1);

  // exterior elevations
  const ext = exteriorElevations(project, floors, solved.plans);
  if (ext.length) {
    const s = Math.min(...ext.map((v) => fitScale(v.bounds.maxX - v.bounds.minX, v.bounds.maxY - v.bounds.minY, { w: area.w, h: (area.h - GAP) / 2 }, [1 / 48, 1 / 64, 1 / 96, 1 / 128])));
    add('A2', 'EXTERIOR ELEVATIONS', ext.map((v) => elevView(v, s)));
  }
  // interior elevations: cabinet runs + hand-sketched elevations
  const intViews: View[] = [];
  for (const d of [...floors, ...enl]) {
    const pd = solved.plans.get(d.id)!;
    for (const v of interiorElevations(project, d, pd)) intViews.push(elevView(v, fitScale(v.bounds.maxX - v.bounds.minX, v.bounds.maxY - v.bounds.minY, area, [1 / 24, 1 / 32, 1 / 48])));
  }
  for (const d of project.drawings.filter((x) => x.kind === 'elevation' && solved.details.has(x.id))) intViews.push(detailView(d, solved.details.get(d.id)!, area));
  add('A3', 'INTERIOR ELEVATIONS', intViews);

  // 3D
  if (opts.include3d && project.images3d?.length) {
    const n = project.images3d.length;
    const cols = n > 1 ? 2 : 1;
    const rows = Math.ceil(n / cols);
    const vw = (area.w - GAP * (cols - 1)) / cols,
      vh = (area.h - GAP * (rows - 1)) / rows;
    add(
      'A4',
      '3D VIEWS',
      project.images3d.map((im) => ({
        title: im.label.toUpperCase(),
        w: vw,
        h: vh,
        draw: (p, x, y) => p.image(im.dataUrl, x, y, vw, vh - TITLE_H),
      }))
    );
  }
  add('A5', 'WALL TYPES', wallTypeViews(project, solved));
  const maxRows = Math.floor((area.h - 0.8) / ROW_H);
  add('A6', 'SCHEDULES', schedules(project, solved).flatMap((t) => splitTable(t, maxRows)).map(tableView));
  add('A7', 'DETAILS', project.drawings.filter((x) => x.kind === 'detail' && solved.details.has(x.id)).map((d) => detailView(d, solved.details.get(d.id)!, area)));

  const flags = [...[...solved.plans.values()].flatMap((d) => d.flags), ...[...solved.details.values()].flatMap((d) => d.flags)];
  const open = flags.filter((f) => f.severity !== 'info');
  if (opts.includeIssues && open.length) {
    const name = (id: string) => project.drawings.find((d) => d.id === id)?.name.toUpperCase() ?? '';
    const t: Table = { title: 'OPEN REVIEW ISSUES (REMOVE BEFORE ISSUE)', cols: [{ h: '#', w: 0.4 }, { h: 'SEVERITY', w: 0.9 }, { h: 'DRAWING', w: 1.6 }, { h: 'ISSUE', w: Math.min(area.w - 3.0, 16) }], rows: open.map((f, i) => [String(i + 1), f.severity.toUpperCase(), name(f.drawingId), f.message]) };
    const pages = splitTable(t, maxRows).map(tableView);
    pack(pages, area).forEach((pg, i) => sheets.push({ number: `X0.${i + 1}`, title: 'REVIEW ISSUES', views: pg }));
  }
  return { sheets, solved, flags };
}

export function renderSheet(project: Project, set: Sheet[], index: number): string {
  const sheet = set[index];
  const a = layoutArea(project);
  const p = new SvgPainter(a.W, a.H);
  // border
  p.poly([{ x: 0.5, y: 0.5 }, { x: a.W - 0.5, y: 0.5 }, { x: a.W - 0.5, y: a.H - 0.5 }, { x: 0.5, y: a.H - 0.5 }], true, { w: LW.heavy });
  titleBlock(p, project, sheet, a);
  if (sheet.cover) cover(p, project, set, a);
  type PV = View & { _x?: number; _y?: number };
  const vs = sheet.views as PV[];
  // centre the packed block in the drawing area (tables stay top-left)
  const bw = Math.max(0, ...vs.map((v) => (v._x ?? 0) + v.w)),
    bh = Math.max(0, ...vs.map((v) => (v._y ?? 0) + v.h));
  const isTable = vs.every((v) => !v.title);
  const ox = isTable ? 0 : Math.max(0, (a.w - bw) / 2),
    oy = isTable ? 0 : Math.max(0, (a.h - bh) / 2);
  vs.forEach((v, i) => {
    const x = a.x + ox + (v._x ?? 0),
      y = a.y + oy + (v._y ?? 0);
    v.draw(p, x, y);
    if (v.title) viewTitle(p, x, y + v.h - TITLE_H, v.w, String(i + 1), v.title, v.scale);
  });
  return p.toString();
}

function titleBlock(p: SvgPainter, project: Project, sheet: Sheet, a: ReturnType<typeof layoutArea>) {
  const x0 = a.W - 0.5 - a.tb,
    x1 = a.W - 0.5;
  const y0 = 0.5,
    y1 = a.H - 0.5;
  const info = project.info;
  const cx = x0 + 0.15;
  const tw = a.tb - 0.3;
  p.line({ x: x0, y: y0 }, { x: x0, y: y1 }, { w: LW.heavy });
  let y = y0 + 0.25;
  if (info.logoDataUrl) {
    p.image(info.logoDataUrl, cx, y, tw, 0.9);
    y += 1.05;
  }
  const fit = (t: string, size: number) => {
    let s = size;
    while (s > 0.06 && textWidth(t, s) > tw) s *= 0.92;
    return s;
  };
  if (info.firmName) {
    p.text({ x: cx, y: y + 0.18 }, info.firmName.toUpperCase(), { size: fit(info.firmName.toUpperCase(), 0.2), weight: 'bold' });
    y += 0.3;
  }
  if (info.firmLine2) {
    p.text({ x: cx, y: y + 0.1 }, info.firmLine2, { size: fit(info.firmLine2, 0.09) });
    y += 0.25;
  }
  y += 0.1;
  p.line({ x: x0, y }, { x: x1, y }, { w: LW.medium });
  const field = (label: string, value: string, size = 0.12) => {
    p.text({ x: cx, y: y + 0.17 }, label, { size: 0.065, color: '#444' });
    const lines = wrap(value || '—', size, tw);
    lines.forEach((l, i) => p.text({ x: cx, y: y + 0.36 + i * size * 1.25 }, l, { size, weight: 'bold' }));
    y += 0.3 + lines.length * size * 1.25 + 0.08;
  };
  field('PROJECT', info.name.toUpperCase(), 0.15);
  field('ADDRESS', info.address.toUpperCase(), 0.1);
  field('CLIENT', info.client.toUpperCase(), 0.1);
  p.line({ x: x0, y }, { x: x1, y }, { w: LW.medium });
  // revisions
  p.text({ x: cx, y: y + 0.18 }, 'REVISIONS', { size: 0.075, weight: 'bold' });
  y += 0.25;
  const revs = info.revisions.slice(-6);
  for (const r of revs) {
    p.text({ x: cx, y: y + 0.12 }, `${r.num}`, { size: 0.075 });
    p.text({ x: cx + 0.3, y: y + 0.12 }, r.date, { size: 0.075 });
    p.text({ x: cx + 1.1, y: y + 0.12 }, r.desc.toUpperCase().slice(0, Math.floor((tw - 1.1) / 0.05)), { size: 0.075 });
    y += 0.18;
  }
  // bottom: drawn by / date / sheet title / number
  const by = y1 - 2.3;
  p.line({ x: x0, y: by }, { x: x1, y: by }, { w: LW.medium });
  p.text({ x: cx, y: by + 0.2 }, 'DRAWN BY', { size: 0.065, color: '#444' });
  p.text({ x: cx, y: by + 0.4 }, (info.drawnBy || '—').toUpperCase(), { size: 0.11, weight: 'bold' });
  p.text({ x: cx + tw / 2, y: by + 0.2 }, 'DATE', { size: 0.065, color: '#444' });
  p.text({ x: cx + tw / 2, y: by + 0.4 }, info.date || new Date().toISOString().slice(0, 10), { size: 0.11, weight: 'bold' });
  p.line({ x: x0, y: by + 0.55 }, { x: x1, y: by + 0.55 }, { w: LW.light });
  p.text({ x: cx, y: by + 0.75 }, 'SHEET TITLE', { size: 0.065, color: '#444' });
  wrap(sheet.title, 0.14, tw).forEach((l, i) => p.text({ x: cx, y: by + 0.98 + i * 0.18 }, l, { size: 0.14, weight: 'bold' }));
  p.line({ x: x0, y: by + 1.35 }, { x: x1, y: by + 1.35 }, { w: LW.light });
  p.text({ x: cx, y: by + 1.55 }, 'SHEET', { size: 0.065, color: '#444' });
  p.text({ x: (x0 + x1) / 2, y: by + 2.1 }, sheet.number, { size: 0.55, weight: 'bold', anchor: 'middle' });
}

function wrap(text: string, size: number, width: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (textWidth(t, size) > width && cur) {
      lines.push(cur);
      cur = w;
    } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

function cover(p: SvgPainter, project: Project, set: Sheet[], a: ReturnType<typeof layoutArea>) {
  const info = project.info;
  p.text({ x: a.x, y: a.y + 0.8 }, (info.name || 'PROJECT').toUpperCase(), { size: 0.6, weight: 'bold' });
  p.text({ x: a.x, y: a.y + 1.25 }, (info.address || '').toUpperCase(), { size: 0.22 });
  if (info.client) p.text({ x: a.x, y: a.y + 1.6 }, `FOR ${info.client.toUpperCase()}`, { size: 0.18 });
  // sheet index
  const ix = a.x,
    iy = a.y + 2.4;
  p.text({ x: ix, y: iy }, 'SHEET INDEX', { size: 0.16, weight: 'bold' });
  set.forEach((s, i) => {
    p.text({ x: ix, y: iy + 0.35 + i * 0.22 }, s.number, { size: 0.11, weight: 'bold' });
    p.text({ x: ix + 0.8, y: iy + 0.35 + i * 0.22 }, s.title, { size: 0.11 });
  });
  // general notes
  const nx = a.x + Math.min(6, a.w * 0.35),
    ny = iy;
  const notes = [
    'ALL DIMENSIONS ARE TO FACE OF FINISH UNLESS NOTED OTHERWISE.',
    'WRITTEN DIMENSIONS GOVERN. DO NOT SCALE DRAWINGS.',
    'CODE REFERENCE: 2024 INTERNATIONAL RESIDENTIAL CODE (IRC). CODE NOTES ON THESE SHEETS ARE ADVISORY AND MUST BE VERIFIED.',
    'EXTERIOR WALLS: SEE WALL TYPES. TYPICAL INTERIOR PARTITIONS 2x4 WOOD STUDS W/ 1/2" GYPSUM BOARD EACH SIDE.',
    'VERIFY ALL CONDITIONS AND DIMENSIONS IN THE FIELD BEFORE STARTING WORK.',
    'ROOF SHOWN ON ELEVATIONS IS SCHEMATIC.',
  ];
  p.text({ x: nx, y: ny }, 'GENERAL NOTES', { size: 0.16, weight: 'bold' });
  let yy = ny + 0.35;
  notes.forEach((n, i) => {
    const lines = wrap(n, 0.1, Math.min(6, a.w * 0.3));
    lines.forEach((l, j) => p.text({ x: nx + (j ? 0.3 : 0), y: yy + j * 0.15 }, j ? l : `${i + 1}.  ${l}`, { size: 0.1 }));
    yy += lines.length * 0.15 + 0.1;
  });
  const img = project.images3d?.[0];
  if (img) {
    const ix2 = nx + Math.min(6, a.w * 0.3) + 0.6;
    const w = a.x + a.w - ix2,
      h = a.h - 2.6;
    if (w > 3) p.image(img.dataUrl, ix2, a.y + 2.2, w, h);
  }
}

export function renderSheetSet(project: Project, opts: SheetOptions): { svgs: string[]; sheets: Sheet[]; flags: Flag[] } {
  const { sheets, flags } = buildSheetSet(project, opts);
  return { svgs: sheets.map((_, i) => renderSheet(project, sheets, i)), sheets, flags };
}
