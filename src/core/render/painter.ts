// Drawing back-ends. Coordinates are in the current frame (model inches inside a viewport,
// paper inches on the sheet). Line widths and text sizes are always given in PAPER inches;
// the painter divides by the current scale so they print at the right size.
import type { Pt } from '../types';

export type Fill = 'none' | 'white' | 'poche' | 'black' | 'grey' | 'light' | 'brick' | 'insul' | 'concrete' | 'stone' | 'wood' | 'glass' | 'water' | 'grass' | 'hatch' | 'crosshatch' | 'red' | 'siding' | 'brick-elev';

export interface Style {
  w?: number; // paper inches
  color?: string;
  dash?: 'dashed' | 'hidden' | 'center' | 'dot';
  fill?: Fill;
  layer?: string;
  opacity?: number;
}

export interface TextOpts {
  size: number; // paper inches (cap height ~ 0.72 * size)
  anchor?: 'start' | 'middle' | 'end';
  baseline?: 'bottom' | 'middle' | 'top';
  rotate?: number; // degrees, clockwise on screen
  weight?: 'normal' | 'bold';
  color?: string;
  layer?: string;
  italic?: boolean;
  font?: 'sans' | 'hand';
}

export const LW = { heavy: 0.028, medium: 0.016, light: 0.009, fine: 0.005, hair: 0.003 };

export interface Painter {
  readonly k: number; // model units per paper inch in the current frame
  push(tx: number, ty: number, scale: number): void; // frame' = translate(tx,ty) * scale (paper inches per model unit)
  pop(): void;
  line(a: Pt, b: Pt, s?: Style): void;
  poly(pts: Pt[], closed: boolean, s?: Style): void;
  /** polygon with holes (rings), filled with s.fill and stroked with s.w if given */
  shape(rings: Pt[][], s?: Style): void;
  circle(c: Pt, r: number, s?: Style): void;
  ellipse(c: Pt, rx: number, ry: number, s?: Style): void;
  arc(c: Pt, r: number, a0: number, a1: number, s?: Style): void; // radians, screen angles (y down)
  text(p: Pt, str: string, o: TextOpts): void;
  image(dataUrl: string, x: number, y: number, w: number, h: number): void;
  raw?(svg: string): void;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f = (n: number) => (Math.abs(n) < 1e-9 ? '0' : Number(n.toFixed(4)).toString());

export function textWidth(str: string, size: number): number {
  let w = 0;
  for (const ch of str) w += /[il.,:;'|!]/.test(ch) ? 0.28 : /[mwMW@]/.test(ch) ? 0.85 : /[A-Z0-9#]/.test(ch) ? 0.66 : ch === ' ' ? 0.3 : 0.55;
  return w * size;
}

// ------------------------------------------------------------------ SVG

const FONT = `'Arial Narrow', 'Liberation Sans Narrow', Arial, Helvetica, sans-serif`;
const HAND = `'Architects Daughter', 'Segoe Print', 'Comic Sans MS', ${FONT}`;

export class SvgPainter implements Painter {
  private out: string[] = [];
  private stack: { tx: number; ty: number; s: number; k: number }[] = [];
  k = 1;
  private clipN = 0;
  private pats = new Map<string, { fill: Fill; k: number }>();
  private fillRef(fill: Fill): string {
    const solid = solidFill(fill);
    if (solid) return solid;
    const id = `pat-${fill}-${Number(this.k.toPrecision(6))}`.replace(/[^a-zA-Z0-9-]/g, '_');
    if (!this.pats.has(id)) this.pats.set(id, { fill, k: this.k });
    return `url(#${id})`;
  }
  /** <defs> for the patterns used so far (needed when embedding body() elsewhere). */
  defs(): string {
    return svgDefs([...this.pats].map(([id, v]) => ({ id, ...v })));
  }
  constructor(public width: number, public height: number, private units: 'in' | 'px' = 'in') {}

  push(tx: number, ty: number, scale: number) {
    this.stack.push({ tx, ty, s: scale, k: this.k });
    this.k = this.k / scale;
    this.out.push(`<g transform="translate(${f(tx)} ${f(ty)}) scale(${f(scale)})">`);
  }
  pop() {
    const st = this.stack.pop();
    if (st) this.k = st.k;
    this.out.push('</g>');
  }
  private attrs(s: Style = {}, defaultFill: Fill = 'none'): string {
    const parts: string[] = [];
    const fill = s.fill ?? defaultFill;
    parts.push(`fill="${this.fillRef(fill)}"`);
    if (s.w !== undefined && s.w > 0) {
      const w = s.w * this.k;
      parts.push(`stroke="${s.color ?? '#000'}" stroke-width="${f(w)}" stroke-linecap="round" stroke-linejoin="round"`);
      if (s.dash) {
        const u = this.k;
        const d = s.dash === 'dashed' ? [0.09, 0.05] : s.dash === 'hidden' ? [0.06, 0.04] : s.dash === 'center' ? [0.25, 0.05, 0.05, 0.05] : [0.01, 0.04];
        parts.push(`stroke-dasharray="${d.map((x) => f(x * u)).join(' ')}"`);
      }
    } else parts.push('stroke="none"');
    if (s.opacity !== undefined) parts.push(`opacity="${s.opacity}"`);
    return parts.join(' ');
  }
  line(a: Pt, b: Pt, s: Style = { w: LW.medium }) {
    this.out.push(`<line x1="${f(a.x)}" y1="${f(a.y)}" x2="${f(b.x)}" y2="${f(b.y)}" ${this.attrs(s)}/>`);
  }
  poly(pts: Pt[], closed: boolean, s: Style = { w: LW.medium }) {
    if (pts.length < 2) return;
    const d = pts.map((p) => `${f(p.x)},${f(p.y)}`).join(' ');
    this.out.push(`<${closed ? 'polygon' : 'polyline'} points="${d}" ${this.attrs(s)}/>`);
  }
  shape(rings: Pt[][], s: Style = {}) {
    const d = rings
      .filter((r) => r.length >= 3)
      .map((r) => 'M' + r.map((p) => `${f(p.x)} ${f(p.y)}`).join('L') + 'Z')
      .join('');
    if (!d) return;
    this.out.push(`<path d="${d}" fill-rule="evenodd" ${this.attrs(s)}/>`);
  }
  circle(c: Pt, r: number, s: Style = { w: LW.medium }) {
    this.out.push(`<circle cx="${f(c.x)}" cy="${f(c.y)}" r="${f(r)}" ${this.attrs(s)}/>`);
  }
  ellipse(c: Pt, rx: number, ry: number, s: Style = { w: LW.medium }) {
    this.out.push(`<ellipse cx="${f(c.x)}" cy="${f(c.y)}" rx="${f(rx)}" ry="${f(ry)}" ${this.attrs(s)}/>`);
  }
  arc(c: Pt, r: number, a0: number, a1: number, s: Style = { w: LW.light }) {
    const p0 = { x: c.x + r * Math.cos(a0), y: c.y + r * Math.sin(a0) };
    const p1 = { x: c.x + r * Math.cos(a1), y: c.y + r * Math.sin(a1) };
    let da = a1 - a0;
    const large = Math.abs(da) > Math.PI ? 1 : 0;
    const sweep = da > 0 ? 1 : 0;
    this.out.push(`<path d="M${f(p0.x)} ${f(p0.y)}A${f(r)} ${f(r)} 0 ${large} ${sweep} ${f(p1.x)} ${f(p1.y)}" ${this.attrs(s)}/>`);
    da = 0;
  }
  text(p: Pt, str: string, o: TextOpts) {
    if (!str) return;
    const size = o.size * this.k;
    const anchor = o.anchor ?? 'start';
    const dy = o.baseline === 'middle' ? 0.36 * size : o.baseline === 'top' ? 0.74 * size : 0;
    const rot = o.rotate ? ` transform="rotate(${f(o.rotate)} ${f(p.x)} ${f(p.y)})"` : '';
    const lines = str.split('\n');
    const lh = size * 1.25;
    const y0 = p.y + dy - (o.baseline === 'middle' ? ((lines.length - 1) * lh) / 2 : o.baseline === 'top' ? 0 : (lines.length - 1) * lh);
    const tsp = lines.map((l, i) => `<tspan x="${f(p.x)}" y="${f(y0 + i * lh)}">${esc(l)}</tspan>`).join('');
    this.out.push(
      `<text font-family="${o.font === 'hand' ? HAND : FONT}" font-size="${f(size)}" text-anchor="${anchor}"${o.weight === 'bold' ? ' font-weight="bold"' : ''}${o.italic ? ' font-style="italic"' : ''} fill="${o.color ?? '#000'}"${rot}>${tsp}</text>`
    );
  }
  image(dataUrl: string, x: number, y: number, w: number, h: number) {
    this.out.push(`<image href="${dataUrl}" x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" preserveAspectRatio="xMidYMid meet"/>`);
  }
  raw(svg: string) {
    this.out.push(svg);
  }
  /** Clip subsequent drawing to a rectangle until popClip(). */
  clipRect(x: number, y: number, w: number, h: number) {
    const id = `clip${++this.clipN}_${Math.random().toString(36).slice(2, 6)}`;
    this.out.push(`<clipPath id="${id}"><rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}"/></clipPath><g clip-path="url(#${id})">`);
  }
  popClip() {
    this.out.push('</g>');
  }
  body(): string {
    return this.out.join('\n');
  }
  toString(): string {
    const u = this.units;
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${f(this.width)}${u}" height="${f(this.height)}${u}" viewBox="0 0 ${f(this.width)} ${f(this.height)}">${this.defs()}<rect x="0" y="0" width="${f(this.width)}" height="${f(this.height)}" fill="#fff"/>${this.body()}</svg>`;
  }
}

function solidFill(fill: Fill): string | null {
  switch (fill) {
    case 'none':
      return 'none';
    case 'white':
      return '#fff';
    case 'poche':
      return '#4a4a4a';
    case 'black':
      return '#000';
    case 'grey':
      return '#bdbdbd';
    case 'light':
      return '#ececec';
    case 'red':
      return '#d33';
    default:
      return null;
  }
}

/** Pattern definitions, drawn in paper inches and scaled by k so they print at a constant size in any frame. */
const PATTERNS: Record<string, { w: number; h: number; body: string; bg?: string }> = (() => {
  const s = 'stroke="#000" fill="none"';
  return {
    hatch: { w: 0.08, h: 0.08, body: `<path d="M0 0.08L0.08 0M-0.02 0.02L0.02 -0.02M0.06 0.1L0.1 0.06" ${s} stroke-width="0.004"/>` },
    brick: { w: 0.06, h: 0.06, body: `<path d="M0 0.06L0.06 0M-0.015 0.015L0.015 -0.015M0.045 0.075L0.075 0.045" ${s} stroke-width="0.005"/>` },
    crosshatch: { w: 0.07, h: 0.07, body: `<path d="M0 0.07L0.07 0M0 0L0.07 0.07" ${s} stroke-width="0.004"/>` },
    insul: { w: 0.12, h: 0.06, body: `<path d="M0 0.03Q0.015 0 0.03 0.03T0.06 0.03T0.09 0.03T0.12 0.03" ${s} stroke-width="0.004"/>` },
    concrete: { w: 0.1, h: 0.1, body: `<circle cx="0.02" cy="0.03" r="0.004" fill="#000"/><circle cx="0.07" cy="0.07" r="0.003" fill="#000"/><path d="M0.05 0.01l0.012 0.008-0.014 0.004z" ${s} stroke-width="0.003"/>` },
    stone: { w: 0.24, h: 0.16, body: `<path d="M0 0.08H0.24M0.12 0V0.08M0.04 0.08V0.16M0.2 0.08V0.16" ${s} stroke-width="0.004"/>` },
    wood: { w: 0.3, h: 0.05, body: `<path d="M0 0.05H0.3" ${s} stroke-width="0.003"/>` },
    glass: { w: 0.1, h: 0.1, body: `<path d="M0.02 0.06L0.06 0.02M0.05 0.08L0.08 0.05" stroke="#7aa" fill="none" stroke-width="0.004"/>`, bg: '#eef7f7' },
    water: { w: 0.2, h: 0.08, body: `<path d="M0 0.04Q0.05 0.01 0.1 0.04T0.2 0.04" stroke="#58a" fill="none" stroke-width="0.004"/>`, bg: '#e8f2fa' },
    grass: { w: 0.12, h: 0.12, body: `<path d="M0.02 0.05l0.01 -0.02 0.01 0.02M0.08 0.11l0.01 -0.02 0.01 0.02" stroke="#363" fill="none" stroke-width="0.004"/>` },
    siding: { w: 0.4, h: 0.07, body: `<path d="M0 0.07H0.4" stroke="#000" stroke-width="0.003"/>` },
    'brick-elev': { w: 0.16, h: 0.054, body: `<path d="M0 0.027H0.16M0 0.054H0.16M0.04 0V0.027M0.12 0.027V0.054" stroke="#000" stroke-width="0.0025"/>` },
  };
})();

export function svgDefs(used: { id: string; fill: Fill; k: number }[]): string {
  const out = used.map(({ id, fill, k }) => {
    const p = PATTERNS[fill] ?? PATTERNS.hatch;
    return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${p.w}" height="${p.h}" patternTransform="scale(${f(k)})"><rect width="${p.w}" height="${p.h}" fill="${p.bg ?? '#fff'}"/>${p.body}</pattern>`;
  });
  return `<defs>${out.join('')}</defs>`;
}

// ------------------------------------------------------------------ DXF (R12 ASCII, model space, inches)

export class DxfPainter implements Painter {
  private ents: string[] = [];
  private stack: { tx: number; ty: number; s: number }[] = [];
  private layers = new Set<string>(['0']);
  /** paper inches -> model inches for text sizes (1/48 => 48) */
  constructor(private paperToModel = 48) {}
  get k() {
    return this.paperToModel;
  }
  push(tx: number, ty: number, scale: number) {
    this.stack.push({ tx, ty, s: scale });
  }
  pop() {
    this.stack.pop();
  }
  private tf(p: Pt): Pt {
    let q = { ...p };
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const t = this.stack[i];
      q = { x: t.tx + q.x * t.s, y: t.ty + q.y * t.s };
    }
    return { x: q.x, y: -q.y }; // DXF y up
  }
  private L(s?: { layer?: string }) {
    const l = (s?.layer ?? '0').toUpperCase();
    this.layers.add(l);
    return l;
  }
  private e(...pairs: [number, string | number][]) {
    this.ents.push(pairs.map(([c, v]) => `${c}\n${typeof v === 'number' ? Number(v.toFixed(6)) : v}`).join('\n'));
  }
  line(a: Pt, b: Pt, s?: Style) {
    const p = this.tf(a),
      q = this.tf(b);
    const lt = s?.dash ? (s.dash === 'center' ? 'CENTER' : 'DASHED') : 'CONTINUOUS';
    this.e([0, 'LINE'], [8, this.L(s)], [6, lt], [10, p.x], [20, p.y], [30, 0], [11, q.x], [21, q.y], [31, 0]);
  }
  poly(pts: Pt[], closed: boolean, s?: Style) {
    for (let i = 0; i < pts.length - 1; i++) this.line(pts[i], pts[i + 1], s);
    if (closed && pts.length > 2) this.line(pts[pts.length - 1], pts[0], s);
  }
  shape(rings: Pt[][], s?: Style) {
    if (s?.w === undefined && s?.fill && s.fill !== 'none') {
      // outline filled shapes so they still show in CAD
      for (const r of rings) this.poly(r, true, { ...s });
      return;
    }
    if (s?.w) for (const r of rings) this.poly(r, true, s);
  }
  circle(c: Pt, r: number, s?: Style) {
    const p = this.tf(c);
    this.e([0, 'CIRCLE'], [8, this.L(s)], [10, p.x], [20, p.y], [30, 0], [40, r * this.scale()]);
  }
  ellipse(c: Pt, rx: number, ry: number, s?: Style) {
    const n = 32;
    const pts: Pt[] = [];
    for (let i = 0; i < n; i++) pts.push({ x: c.x + rx * Math.cos((i / n) * Math.PI * 2), y: c.y + ry * Math.sin((i / n) * Math.PI * 2) });
    this.poly(pts, true, s);
  }
  arc(c: Pt, r: number, a0: number, a1: number, s?: Style) {
    const p = this.tf(c);
    // screen angles (y down) -> DXF angles (y up), counter-clockwise from start to end
    let s0 = (-a0 * 180) / Math.PI,
      s1 = (-a1 * 180) / Math.PI;
    if (a1 > a0) [s0, s1] = [s1, s0];
    this.e([0, 'ARC'], [8, this.L(s)], [10, p.x], [20, p.y], [30, 0], [40, r * this.scale()], [50, ((s0 % 360) + 360) % 360], [51, ((s1 % 360) + 360) % 360]);
  }
  text(p: Pt, str: string, o: TextOpts) {
    const q = this.tf(p);
    const h = o.size * 0.72 * this.paperToModel;
    const lines = str.split('\n');
    lines.forEach((l, i) => {
      const y = q.y - i * h * 1.6;
      const halign = o.anchor === 'middle' ? 1 : o.anchor === 'end' ? 2 : 0;
      const valign = o.baseline === 'middle' ? 2 : o.baseline === 'top' ? 3 : 0;
      const pairs: [number, string | number][] = [[0, 'TEXT'], [8, this.L(o)], [10, q.x], [20, y], [30, 0], [40, h], [1, l], [50, -(o.rotate ?? 0)]];
      if (halign || valign) pairs.push([72, halign], [11, q.x], [21, y], [31, 0], [73, valign]);
      this.e(...pairs);
    });
  }
  image() {}
  private scale() {
    return this.stack.reduce((s, t) => s * t.s, 1);
  }
  toString(): string {
    const layers = [...this.layers];
    const colors: Record<string, number> = { 'A-WALL': 7, 'A-WALL-PATT': 8, 'A-DOOR': 3, 'A-GLAZ': 4, 'A-FLOR-CASE': 6, 'P-FIXT': 5, 'A-FLOR-STRS': 2, 'A-ANNO-DIMS': 1, 'A-ANNO-TEXT': 7, 'A-AREA-IDEN': 7, 'A-SITE': 8, 'A-EQPM': 5 };
    const ltypes = `0\nTABLE\n2\nLTYPE\n70\n3\n0\nLTYPE\n2\nCONTINUOUS\n70\n0\n3\nSolid line\n72\n65\n73\n0\n40\n0.0\n0\nLTYPE\n2\nDASHED\n70\n0\n3\n__ __ __\n72\n65\n73\n2\n40\n6.0\n49\n4.0\n49\n-2.0\n0\nLTYPE\n2\nCENTER\n70\n0\n3\n____ _ ____\n72\n65\n73\n4\n40\n12.0\n49\n8.0\n49\n-1.5\n49\n1.0\n49\n-1.5\n0\nENDTAB`;
    const ltab = `0\nTABLE\n2\nLAYER\n70\n${layers.length}\n` + layers.map((l) => `0\nLAYER\n2\n${l}\n70\n0\n62\n${colors[l] ?? 7}\n6\nCONTINUOUS`).join('\n') + '\n0\nENDTAB';
    return `0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n0\nSECTION\n2\nTABLES\n${ltypes}\n${ltab}\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${this.ents.join('\n')}\n0\nENDSEC\n0\nEOF\n`;
  }
}
