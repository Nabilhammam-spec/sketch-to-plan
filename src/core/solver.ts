// One-dimensional constraint solver used for each plan axis and for 2D detail drawings.
//
// Variables are positions along one axis with a weak "hint" (from the sketch).
// Hard constraints say pos(b) - pos(a) = value (from handwritten dimensions).
// Constraints are applied in priority order with a weighted union-find; a constraint that
// contradicts already-accepted ones by more than the tolerance is reported as a conflict and
// is NOT applied (conflicts are flagged, never spread). Each connected component is then
// placed by least squares against the hints, which has a closed form (mean offset).

export interface AxisVar {
  id: string;
  hint: number;
  exact?: boolean; // placed deliberately: estimate is not rounded
}

export interface AxisConstraint {
  id: string;
  a: string;
  b: string;
  value: number; // pos(b) - pos(a)
  priority: number;
}

export interface AxisConflict {
  id: string;
  value: number;
  implied: number;
  path: string[]; // ids of accepted constraints that imply the other value
}

export interface AxisResult {
  pos: Map<string, number>;
  conflicts: AxisConflict[];
  /** component id per variable (root id) */
  component: Map<string, string>;
  /** the component that holds the most hard constraints (treated as the reference frame) */
  mainComponent: string | null;
  /** variables whose position (relative to the main component) is fixed by dimensions */
  determined: Set<string>;
  applied: Set<string>;
}

export function solveAxis(
  vars: AxisVar[],
  constraints: AxisConstraint[],
  opts: { tolerance?: number; roundEstimatesTo?: number } = {}
): AxisResult {
  const tol = opts.tolerance ?? 0.125;
  const roundTo = opts.roundEstimatesTo ?? 1;
  const parent = new Map<string, string>();
  const pot = new Map<string, number>(); // pos(x) - pos(parent(x))
  const hint = new Map<string, number>();
  for (const v of vars) {
    parent.set(v.id, v.id);
    pot.set(v.id, 0);
    hint.set(v.id, v.hint);
  }

  const find = (x: string): [string, number] => {
    let p = parent.get(x)!;
    if (p === x) return [x, 0];
    const [root, off] = find(p);
    const total = pot.get(x)! + off;
    parent.set(x, root);
    pot.set(x, total);
    return [root, total];
  };

  // adjacency of accepted constraints, for explaining conflicts
  const adj = new Map<string, { to: string; id: string }[]>();
  const link = (a: string, b: string, id: string) => {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push({ to: b, id });
    adj.get(b)!.push({ to: a, id });
  };
  const pathBetween = (a: string, b: string): string[] => {
    const prev = new Map<string, { from: string; id: string }>();
    const q = [a];
    const seen = new Set([a]);
    while (q.length) {
      const c = q.shift()!;
      if (c === b) break;
      for (const e of adj.get(c) ?? []) {
        if (seen.has(e.to)) continue;
        seen.add(e.to);
        prev.set(e.to, { from: c, id: e.id });
        q.push(e.to);
      }
    }
    const ids: string[] = [];
    let c = b;
    while (prev.has(c)) {
      const p = prev.get(c)!;
      ids.push(p.id);
      c = p.from;
    }
    return ids.reverse();
  };

  const conflicts: AxisConflict[] = [];
  const applied = new Set<string>();
  const sorted = [...constraints].sort((x, y) => y.priority - x.priority);
  const hardCount = new Map<string, number>();
  for (const c of sorted) {
    if (!parent.has(c.a) || !parent.has(c.b) || c.a === c.b) continue;
    const [ra, pa] = find(c.a);
    const [rb, pb] = find(c.b);
    if (ra === rb) {
      const implied = pb - pa;
      if (Math.abs(implied - c.value) > tol) {
        conflicts.push({ id: c.id, value: c.value, implied, path: pathBetween(c.a, c.b) });
      } else {
        applied.add(c.id);
        link(c.a, c.b, c.id);
      }
      continue;
    }
    // attach rb under ra: pos(rb) - pos(ra) = pa + value - pb
    parent.set(rb, ra);
    pot.set(rb, pa + c.value - pb);
    hardCount.set(ra, (hardCount.get(ra) ?? 0) + (hardCount.get(rb) ?? 0) + 1);
    applied.add(c.id);
    link(c.a, c.b, c.id);
  }

  // group by component
  const comps = new Map<string, string[]>();
  for (const v of vars) {
    const [r] = find(v.id);
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r)!.push(v.id);
  }
  let main: string | null = null;
  let best = 0;
  for (const [r] of comps) {
    const n = hardCount.get(r) ?? 0;
    if (n > best) {
      best = n;
      main = r;
    }
  }

  const pos = new Map<string, number>();
  const component = new Map<string, string>();
  const offsets = new Map<string, number>();
  for (const [r, members] of comps) {
    let s = 0;
    for (const m of members) s += hint.get(m)! - find(m)[1];
    offsets.set(r, s / members.length);
  }
  // reference frame: shift the main component so its hint fit is exact; round others relative to it
  const mainOff = main ? offsets.get(main)! : 0;
  const exact = new Set(vars.filter((v) => v.exact).map((v) => v.id));
  for (const [r, members] of comps) {
    let off = offsets.get(r)!;
    // a free-standing variable the user placed keeps its exact position
    const round = r !== main && !(members.length === 1 && exact.has(members[0]));
    if (round) off = mainOff + Math.round((off - mainOff) / roundTo) * roundTo;
    for (const m of members) {
      const p = off + find(m)[1];
      pos.set(m, round && members.length === 1 ? mainOff + Math.round((p - mainOff) / roundTo) * roundTo : p);
      component.set(m, r);
    }
  }
  const determined = new Set<string>();
  if (main) for (const m of comps.get(main)!) determined.add(m);
  return { pos, conflicts, component, mainComponent: main, determined, applied };
}
