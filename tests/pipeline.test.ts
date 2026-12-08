import { describe, it, expect } from 'vitest';
import { writeFileSync, mkdirSync } from 'node:fs';
import { newProject } from '../src/core/defaults';
import { buildPlanDrawing } from '../src/core/build';
import { solvePlan } from '../src/core/plan';
import { renderPlan, SHEET_OPTS, EDITOR_OPTS, planExtents } from '../src/core/render/plan';
import { SvgPainter, DxfPainter } from '../src/core/render/painter';
import { sample1, SAMPLE1_SIZE } from '../src/core/demo/sample1';
import { formatFtIn } from '../src/core/units';

const OUT = process.env.S2P_OUT;

describe('sample 1 pipeline', () => {
  const project = newProject();
  const dw = buildPlanDrawing(project, {
    kind: 'floor-plan',
    name: 'Second Floor',
    sketch: { dataUrl: '', ...SAMPLE1_SIZE },
    plan: sample1,
  });
  project.drawings.push(dw);
  const d = solvePlan(project, dw);

  it('builds walls, rooms and openings', () => {
    expect(dw.plan!.walls.length).toBeGreaterThan(25);
    expect(d.rooms.filter((r) => r.name).length).toBeGreaterThanOrEqual(10);
    expect(d.openings.size).toBe(sample1.openings.length);
  });

  it('honours the written dimensions', () => {
    const byRaw = (raw: string) => [...d.dims.values()].find((g) => g.dim.raw === raw)!;
    for (const [raw, v] of [
      [`46'`, 552],
      [`12'2"`, 146],
      [`15'`, 180],
      [`23'4"`, 280],
      [`25'3"`, 303],
    ] as const) {
      const g = byRaw(raw);
      expect(g, raw).toBeTruthy();
      expect(g.status, raw).toBe('ok');
      expect(Math.abs(g.measured - v), `${raw} measured ${formatFtIn(g.measured)}`).toBeLessThan(0.2);
    }
    const fp = d.footprints[0];
    const ys = fp.map((p) => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(552, 1);
  });

  it('renders svg and dxf', () => {
    const k = 48;
    const ext = planExtents(d, k, true);
    const s = 1 / 48;
    const p = new SvgPainter(ext.w * s + 1, ext.h * s + 1);
    p.push(0.5 - ext.minX * s, 0.5 - ext.minY * s, s);
    renderPlan(p, project, dw, d, SHEET_OPTS('detailed'));
    p.pop();
    const svg = p.toString();
    expect(svg).toContain('<svg');
    const dxf = new DxfPainter(48);
    renderPlan(dxf, project, dw, d, SHEET_OPTS('clean'));
    const dxfText = dxf.toString();
    expect(dxfText).toContain('A-WALL');
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(`${OUT}/plan-detailed.svg`, svg);
      writeFileSync(`${OUT}/plan.dxf`, dxfText);
      const p2 = new SvgPainter(ext.w * s + 1, ext.h * s + 1);
      p2.push(0.5 - ext.minX * s, 0.5 - ext.minY * s, s);
      renderPlan(p2, project, dw, d, EDITOR_OPTS);
      p2.pop();
      writeFileSync(`${OUT}/plan-editor.svg`, p2.toString());
      writeFileSync(`${OUT}/flags.json`, JSON.stringify(d.flags.map((f) => [f.severity, f.code, f.message]), null, 1));
    }
  });
});
