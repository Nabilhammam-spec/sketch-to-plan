import { describe, it, expect } from 'vitest';
import { writeFileSync, mkdirSync } from 'node:fs';
import { demoProject } from '../src/core/demo/demo';
import { renderSheetSet } from '../src/core/render/sheets';
import { solveDetail } from '../src/core/detail';

const OUT = process.env.S2P_OUT;

describe('sheet set', () => {
  it('solves the sink detail from its written dimensions', () => {
    const p = demoProject();
    const det = p.drawings.find((d) => d.detail)!;
    const dd = solveDetail(det);
    const byRaw = (r: string) => det.detail!.dims.filter((d) => d.raw === r).map((d) => dd.dims.get(d.id)!);
    expect(byRaw(`30"`)[0].measured).toBeCloseTo(30, 2);
    expect(byRaw(`22"`)[0].measured).toBeCloseTo(22, 2);
    expect(byRaw(`34`)[0].measured).toBeCloseTo(34, 2);
    expect(byRaw(`14"`)[0].measured).toBeCloseTo(14, 2);
    expect([...dd.dims.values()].filter((g) => g.status === 'conflict').length).toBe(0);
  });
  it('renders every sheet', () => {
    const p = demoProject();
    p.images3d = [];
    const { svgs, sheets } = renderSheetSet(p, { includeIssues: true, include3d: true });
    expect(sheets.map((s) => s.number)).toContain('A1.1');
    expect(sheets.map((s) => s.number)).toContain('A2.1');
    expect(sheets.map((s) => s.number)).toContain('A6.1');
    for (const s of svgs) expect(s.startsWith('<svg')).toBe(true);
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      svgs.forEach((s, i) => writeFileSync(`${OUT}/sheet-${String(i).padStart(2, '0')}-${sheets[i].number}.svg`, s));
    }
  });
});
