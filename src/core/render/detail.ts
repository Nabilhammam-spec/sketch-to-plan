// Draw a solved 2D detail / elevation sketch.
import type { Drawing } from '../types';
import type { DetailDerived } from '../detail';
import { primGeom } from '../detail';
import { formatFtIn } from '../units';
import { LW, textWidth, type Painter, type Style, type Fill } from './painter';
import { drawDimLine } from './plan';

export function renderDetail(p: Painter, drawing: Drawing, dd: DetailDerived, mode: 'sheet' | 'editor' = 'sheet') {
  const det = drawing.detail!;
  const k = p.k;
  for (const pr of det.prims) {
    const g = primGeom(pr, dd.pts);
    const w = pr.style === 'heavy' ? LW.heavy : pr.style === 'thin' ? LW.fine : pr.style === 'hidden' || pr.style === 'dashed' ? LW.fine : LW.medium;
    const dash = pr.style === 'hidden' ? 'hidden' : pr.style === 'dashed' ? 'dashed' : pr.style === 'center' ? 'center' : undefined;
    const fill: Fill = !pr.fill || pr.fill === 'none' ? 'none' : pr.fill === 'solid' ? 'poche' : (pr.fill as Fill);
    const s: Style = { w, dash, fill, layer: 'A-DETL' };
    if (g.kind === 'ellipse') p.ellipse(g.c, g.rx, g.ry, s);
    else if (g.closed || fill !== 'none') p.shape([g.pts], s);
    else p.poly(g.pts, false, s);
    if (pr.label && g.kind === 'poly' && g.pts.length) {
      const xs = g.pts.map((q) => q.x),
        ys = g.pts.map((q) => q.y);
      p.text({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }, pr.label.toUpperCase(), { size: 0.07, anchor: 'middle', baseline: 'middle' });
    }
  }
  for (const dm of det.dims) {
    const g = dd.dims.get(dm.id);
    if (!g || g.status === 'unattached' || g.status === 'excluded') continue;
    const color = mode === 'editor' ? (g.status === 'conflict' ? '#d22' : g.status === 'unknown' ? '#c70' : '#1857b8') : undefined;
    const axis = dm.axis === 'diameter' ? 'x' : dm.axis;
    let text = formatFtIn(g.measured, 8, { inchesOnlyBelowFoot: true });
    if (dm.axis === 'diameter') text = `${text} DIA.`;
    drawDimLine(p, g.p1, g.p2, axis, text, k, 1, color);
  }
  for (const l of det.labels) {
    const g = dd.labels.get(l.id);
    if (!g) continue;
    const t = l.text.toUpperCase();
    p.text(g.at, t, { size: l.kind === 'title' ? 0.12 : 0.08, anchor: 'middle', baseline: 'middle', weight: l.kind === 'title' ? 'bold' : 'normal' });
    if (g.leader) {
      const w = textWidth(t, 0.08) * k;
      const start = { x: g.at.x + (g.leader.x > g.at.x ? w / 2 + 0.04 * k : -w / 2 - 0.04 * k), y: g.at.y };
      p.line(start, g.leader, { w: LW.fine });
      p.circle(g.leader, 0.02 * k, { fill: 'black' });
    }
  }
}
