// Project-level helpers: solve every drawing, order floors, align floors over each other.
import type { Project, Drawing, Pt } from './types';
import { solvePlan, type PlanDerived } from './plan';
import { solveDetail, type DetailDerived } from './detail';
import { bbox } from './geometry';

export interface Solved {
  plans: Map<string, PlanDerived>;
  details: Map<string, DetailDerived>;
  floors: Drawing[]; // floor plans, lowest first
}

export function floorsOf(project: Project): Drawing[] {
  return project.drawings.filter((d) => d.kind === 'floor-plan' && d.plan).sort((a, b) => (a.level?.order ?? 0) - (b.level?.order ?? 0));
}

export function solveAll(project: Project): Solved {
  const plans = new Map<string, PlanDerived>();
  const details = new Map<string, DetailDerived>();
  const floors = floorsOf(project);
  floors.forEach((f, i) => {
    const below = floors[i - 1];
    const ftf = below ? (below.level?.ceilingHeight ?? 96) + (below.level?.floorFraming ?? 11.875) : undefined;
    try {
      plans.set(f.id, solvePlan(project, f, ftf ? { floorToFloor: ftf } : undefined));
    } catch (e) {
      console.error('solve failed', f.name, e);
    }
  });
  for (const d of project.drawings) {
    try {
      if (d.plan && !plans.has(d.id)) plans.set(d.id, solvePlan(project, d));
      if (d.detail) details.set(d.id, solveDetail(d, project.settings.dimTolerance));
    } catch (e) {
      console.error('solve failed', d.name, e);
    }
  }
  return { plans, details, floors };
}

/** Elevation (inches above the lowest finished floor) of each floor. */
export function floorElevations(floors: Drawing[]): Map<string, number> {
  const m = new Map<string, number>();
  let z = 0;
  for (const f of floors) {
    m.set(f.id, z);
    z += (f.level?.ceilingHeight ?? 96) + (f.level?.floorFraming ?? 11.875);
  }
  return m;
}

/** Shift that places a floor over the lowest floor: user offset, else top-left footprint corners aligned. */
export function floorOffset(floors: Drawing[], solved: Map<string, PlanDerived>, f: Drawing): Pt {
  if (f.level?.offset) return f.level.offset;
  const base = floors[0];
  if (!base || base.id === f.id) return { x: 0, y: 0 };
  const b0 = solved.get(base.id),
    b1 = solved.get(f.id);
  if (!b0 || !b1 || !b0.footprints.length || !b1.footprints.length) return { x: 0, y: 0 };
  const a = bbox(b0.footprints.flat()),
    b = bbox(b1.footprints.flat());
  return { x: a.minX - b.minX, y: a.minY - b.minY };
}
