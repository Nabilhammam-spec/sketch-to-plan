import { describe, it, expect } from 'vitest';
import { newProject } from '../src/core/defaults';
import { buildPlanDrawing } from '../src/core/build';
import { solvePlan } from '../src/core/plan';
import { moveWallLine, setRoomSize, moveOpening, wallMoveAxis } from '../src/core/edit';
import { sample1, SAMPLE1_SIZE } from '../src/core/demo/sample1';
import type { Drawing, Project } from '../src/core/types';

function setup(): { project: Project; dw: Drawing } {
  const project = newProject();
  const dw = buildPlanDrawing(project, { kind: 'floor-plan', name: 'Second Floor', sketch: { dataUrl: '', ...SAMPLE1_SIZE }, plan: structuredClone(sample1) });
  project.drawings.push(dw);
  return { project, dw };
}

describe('direct plan edits', () => {
  it('moves every wall the user drags by the amount dragged, and nothing else', () => {
    const { project, dw } = setup();
    const before = solvePlan(project, dw);
    let tried = 0;
    for (const w of dw.plan!.walls) {
      const axis = wallMoveAxis(dw.plan!, w.id);
      if (!axis || !before.walls.has(w.id)) continue;
      const plan = structuredClone(dw.plan!);
      const d2: Drawing = { ...dw, plan };
      const err = moveWallLine(plan, before, w.id, 6);
      if (err) continue;
      tried++;
      const after = solvePlan(project, d2);
      const k = axis;
      const a0 = before.walls.get(w.id)!.a[k],
        a1 = after.walls.get(w.id)!.a[k];
      expect(a1 - a0).toBeCloseTo(6, 3);
      // walls not on the moved line keep their position along that axis
      const moved = new Set(plan.nodes.filter((n, i) => n.hx !== dw.plan!.nodes[i].hx || n.hy !== dw.plan!.nodes[i].hy).map((n) => n.id));
      for (const n of plan.nodes) if (!moved.has(n.id)) expect(after.nodes.get(n.id)![k]).toBeCloseTo(before.nodes.get(n.id)![k], 3);
      expect(after.flags.filter((f) => f.code === 'dim-conflict').length).toBeLessThanOrEqual(before.flags.filter((f) => f.code === 'dim-conflict').length);
    }
    expect(tried).toBeGreaterThan(10);
  });

  it('sets a room width by moving one wall', () => {
    const { project, dw } = setup();
    const pd = solvePlan(project, dw);
    let ok = 0;
    for (const room of pd.rooms.filter((r) => r.name && r.width > 60)) {
      const plan = structuredClone(dw.plan!);
      if (setRoomSize(plan, pd, room, 'x', room.width + 12, 'max')) continue;
      ok++;
      const after = solvePlan(project, { ...dw, plan });
      const r2 = after.rooms.find((r) => r.id === room.id)!;
      expect(r2.width).toBeCloseTo(room.width + 12, 4);
      expect(r2.depth).toBeCloseTo(room.depth, 2);
    }
    expect(ok).toBeGreaterThan(3);
  });

  it('refuses a move that would collapse a wall, changing nothing', () => {
    const { project, dw } = setup();
    const pd = solvePlan(project, dw);
    const room = pd.rooms.find((r) => r.name && r.width > 60)!;
    const snap = JSON.stringify(dw.plan);
    const err = setRoomSize(dw.plan!, pd, room, 'x', 2, 'max');
    expect(err).not.toBeNull();
    expect(JSON.stringify(dw.plan)).toBe(snap);
  });

  it('moves an opening along its wall', () => {
    const { project, dw } = setup();
    const pd = solvePlan(project, dw);
    const og = [...pd.openings.values()].find((o) => o.wall.length > o.op.width + 60)!;
    const target = og.offset + 10 <= og.wall.length - og.op.width ? og.offset + 10 : og.offset - 10;
    moveOpening(dw.plan!, pd, og.id, og.wall.id, target);
    const after = solvePlan(project, dw);
    expect(after.openings.get(og.id)!.offset).toBeCloseTo(target, 1);
  });
});
