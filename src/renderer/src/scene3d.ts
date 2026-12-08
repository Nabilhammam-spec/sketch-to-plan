// Builds a three.js model of the floors: walls with openings, floor slabs, cabinets, fixtures,
// stairs and a schematic hip roof. Units are inches; plan (x, y) maps to three (x, -, y), up = +Y.
import * as THREE from 'three';
import type { Project, FixtureKind } from '@core/types';
import type { Solved } from '@core/project';
import { floorElevations, floorOffset } from '@core/project';
import { CAB } from '@core/rules/cabinets';
import { bbox } from '@core/geometry';

export interface SceneOpts {
  upToLevel: number; // highest level order shown
  roof: boolean;
  furniture: boolean;
}

const FIX_H: Partial<Record<FixtureKind, number>> = {
  toilet: 30, sink: 34, vanity: 34, 'double-vanity': 34, tub: 20, 'freestanding-tub': 22, shower: 2, 'kitchen-sink': 36, range: 36, cooktop: 36, oven: 50,
  refrigerator: 70, dishwasher: 34, microwave: 18, washer: 38, dryer: 38, 'water-heater': 60, furnace: 50, fireplace: 42, island: 36, bench: 18, bed: 24,
  nightstand: 24, sofa: 32, chair: 32, table: 30, desk: 30, dresser: 34, shelving: 72, 'closet-rod': 66, column: 96, generic: 30,
};

export function buildScene(project: Project, solved: Solved, opts: SceneOpts): { group: THREE.Group; box: THREE.Box3 } {
  const g = new THREE.Group();
  const floors = solved.floors.filter((f) => (f.level?.order ?? 0) <= opts.upToLevel);
  const elev = floorElevations(solved.floors);
  const brick = project.settings.exteriorFinish === 'brick';
  const M = {
    wallInt: new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.9 }),
    wallExt: new THREE.MeshStandardMaterial({ color: brick ? 0xa65a44 : 0xdfe3e6, roughness: 0.95 }),
    floor: new THREE.MeshStandardMaterial({ color: 0xc8a97e, roughness: 0.8 }),
    slabEdge: new THREE.MeshStandardMaterial({ color: 0xbfbab0, roughness: 1 }),
    cab: new THREE.MeshStandardMaterial({ color: 0xe9e4da, roughness: 0.6 }),
    counter: new THREE.MeshStandardMaterial({ color: 0x8a8d91, roughness: 0.35 }),
    fixture: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 }),
    furn: new THREE.MeshStandardMaterial({ color: 0x9fb2c4, roughness: 0.8 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x9ec9e8, transparent: true, opacity: 0.35, roughness: 0.05 }),
    door: new THREE.MeshStandardMaterial({ color: 0xb89870, roughness: 0.7 }),
    stair: new THREE.MeshStandardMaterial({ color: 0xb7926a, roughness: 0.7 }),
    roof: new THREE.MeshStandardMaterial({ color: 0x5b5f66, roughness: 0.9, side: THREE.DoubleSide }),
  };
  const PLUMB = new Set<FixtureKind>(['toilet', 'sink', 'vanity', 'double-vanity', 'tub', 'freestanding-tub', 'shower', 'kitchen-sink', 'range', 'cooktop', 'oven', 'refrigerator', 'dishwasher', 'microwave', 'washer', 'dryer', 'water-heater', 'furnace', 'fireplace']);

  /** Box from a plan-space centre line: start (x,y) → end, thickness, z range. */
  const beam = (ax: number, ay: number, bx: number, by: number, t: number, z0: number, z1: number, mat: THREE.Material) => {
    const L = Math.hypot(bx - ax, by - ay);
    if (L < 0.01 || z1 - z0 < 0.01) return;
    const m = new THREE.Mesh(new THREE.BoxGeometry(L, z1 - z0, t), mat);
    m.position.set((ax + bx) / 2, (z0 + z1) / 2, (ay + by) / 2);
    m.rotation.y = -Math.atan2(by - ay, bx - ax);
    m.castShadow = m.receiveShadow = true;
    g.add(m);
  };
  /** Prism from a plan polygon. */
  const prism = (pts: { x: number; y: number }[], z0: number, z1: number, mat: THREE.Material) => {
    if (pts.length < 3 || z1 - z0 < 0.01) return;
    const sh = new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, p.y)));
    const geo = new THREE.ExtrudeGeometry(sh, { depth: z1 - z0, bevelEnabled: false });
    // shape is in XY; extrude along +Z. Rotate so plan y → world z and extrusion → world +y.
    geo.rotateX(Math.PI / 2);
    const m = new THREE.Mesh(geo, mat);
    m.position.y = z1;
    m.castShadow = m.receiveShadow = true;
    g.add(m);
  };

  let top = 0;
  let topFloor: { pts: { x: number; y: number }[][]; z: number } | null = null;
  for (const f of floors) {
    const pd = solved.plans.get(f.id);
    if (!pd) continue;
    const z = elev.get(f.id) ?? 0;
    const off = floorOffset(solved.floors, solved.plans, f);
    const sub = new THREE.Group();
    sub.position.set(off.x, 0, off.y);
    g.add(sub);
    const add = (fn: () => void) => {
      const before = g.children.length;
      fn();
      // move what was just added into this floor's group
      for (const c of g.children.slice(before)) sub.add(c);
    };
    const ceil = pd.ceilingHeight;
    const framing = f.level?.floorFraming ?? 11.875;

    add(() => {
      // slab under the floor
      for (const fp of pd.footprints) {
        prism(fp, z - framing, z - 0.75, M.slabEdge);
        prism(fp, z - 0.75, z, M.floor);
      }
      // walls
      for (const w of pd.walls.values()) {
        if (w.wall.kind === 'separator') continue;
        const H = w.wall.kind === 'low-wall' ? 42 : (w.wall.height ?? ceil);
        const mat = w.exterior ? M.wallExt : M.wallInt;
        const ext = w.thickness / 2;
        const ops = [...pd.openings.values()].filter((o) => o.wall.id === w.id).sort((a, b) => a.offset - b.offset);
        const at = (s: number) => ({ x: w.a.x + w.dir.x * s, y: w.a.y + w.dir.y * s });
        let s0 = -ext;
        const seg = (s1: number, s2: number, z0: number, z1: number, m: THREE.Material = mat, t = w.thickness) => {
          const p = at(s1),
            q = at(s2);
          beam(p.x, p.y, q.x, q.y, t, z + z0, z + z1, m);
        };
        for (const o of ops) {
          const a = o.offset - o.op.width / 2,
            b = o.offset + o.op.width / 2;
          seg(s0, a, 0, H);
          const head = Math.min(H, o.op.sill + o.op.height);
          seg(a, b, head, H);
          if (o.op.kind === 'window') {
            seg(a, b, 0, o.op.sill);
            seg(a, b, o.op.sill, head, M.glass, 0.5);
          } else if (o.op.style !== 'cased-opening' && o.op.style !== 'garage') {
            // door leaf, closed, centred in the wall
            seg(a + 1, b - 1, 0, head - 0.5, M.door, 1.5);
          }
          s0 = b;
        }
        seg(s0, w.length + ext, 0, H);
      }
      // cabinets
      for (const c of pd.cabinets.values()) {
        const t = c.run.tier;
        if (t === 'upper') prism(c.poly, z + CAB.upperBottom, z + CAB.upperBottom + CAB.upperHeight, M.cab);
        else if (t === 'tall') prism(c.poly, z, z + CAB.tallHeight, M.cab);
        else {
          const hgt = t === 'vanity' ? CAB.vanityHeight : CAB.baseHeight;
          prism(c.poly, z, z + hgt, M.cab);
          // counter overhangs the front by an inch
          const o = c.out;
          const pp = c.poly.map((p, i) => (i >= 2 ? { x: p.x + o.x, y: p.y + o.y } : p));
          prism(pp, z + hgt, z + hgt + CAB.counter, M.counter);
        }
      }
      // fixtures and furniture
      for (const fx of pd.fixtures.values()) {
        const plumb = PLUMB.has(fx.fx.kind);
        if (!plumb && !opts.furniture) continue;
        const h = FIX_H[fx.fx.kind] ?? 30;
        prism(fx.corners, z, z + h, plumb ? M.fixture : M.furn);
      }
      // stairs: one block per riser, rising in the travel direction
      for (const s of pd.stairs.values()) {
        const { x1, y1, x2, y2 } = s.rect;
        const n = Math.max(2, s.calc.risers);
        const rh = s.calc.riserHeight;
        const goesDown = s.st.goesDown;
        const base = goesDown ? z - s.calc.totalRise : z;
        const dir = s.st.dir;
        const along = dir === 'up' || dir === 'down' ? y2 - y1 : x2 - x1;
        const run = Math.min(Math.abs(along), s.calc.totalRun || Math.abs(along));
        const step = run / (n - 1);
        for (let i = 0; i < n - 1; i++) {
          const zt = base + rh * (i + 1);
          // distance from the bottom end of the stair
          const d0 = i * step,
            d1 = (i + 1) * step;
          let r: { x: number; y: number }[];
          if (dir === 'up') r = [{ x: x1, y: y2 - d1 }, { x: x2, y: y2 - d1 }, { x: x2, y: y2 - d0 }, { x: x1, y: y2 - d0 }];
          else if (dir === 'down') r = [{ x: x1, y: y1 + d0 }, { x: x2, y: y1 + d0 }, { x: x2, y: y1 + d1 }, { x: x1, y: y1 + d1 }];
          else if (dir === 'left') r = [{ x: x2 - d1, y: y1 }, { x: x2 - d0, y: y1 }, { x: x2 - d0, y: y2 }, { x: x2 - d1, y: y2 }];
          else r = [{ x: x1 + d0, y: y1 }, { x: x1 + d1, y: y1 }, { x: x1 + d1, y: y2 }, { x: x1 + d0, y: y2 }];
          prism(r, Math.max(base, zt - 8), zt, M.stair);
        }
      }
    });
    top = Math.max(top, z + ceil);
    topFloor = { pts: pd.footprints.map((fp) => fp.map((p) => ({ x: p.x + off.x, y: p.y + off.y }))), z: z + ceil };
  }

  // schematic 6:12 hip roof over the top floor's bounding box, 12" overhang
  if (opts.roof && topFloor && topFloor.pts.length && opts.upToLevel >= (solved.floors[solved.floors.length - 1]?.level?.order ?? 0)) {
    const b = bbox(topFloor.pts.flat());
    const ov = 12;
    const x1 = b.minX - ov,
      x2 = b.maxX + ov,
      y1 = b.minY - ov,
      y2 = b.maxY + ov;
    const half = Math.min(x2 - x1, y2 - y1) / 2;
    const rise = half * 0.5;
    const z0 = topFloor.z + 12;
    const long = x2 - x1 >= y2 - y1;
    const r1 = long ? { x: x1 + half, y: (y1 + y2) / 2 } : { x: (x1 + x2) / 2, y: y1 + half };
    const r2 = long ? { x: x2 - half, y: (y1 + y2) / 2 } : { x: (x1 + x2) / 2, y: y2 - half };
    const V = (p: { x: number; y: number }, h: number) => new THREE.Vector3(p.x, h, p.y);
    const c = [V({ x: x1, y: y1 }, z0), V({ x: x2, y: y1 }, z0), V({ x: x2, y: y2 }, z0), V({ x: x1, y: y2 }, z0)];
    const R1 = V(r1, z0 + rise),
      R2 = V(r2, z0 + rise);
    const tris = long
      ? [c[0], c[1], R2, c[0], R2, R1, c[1], c[2], R2, c[2], c[3], R1, c[2], R1, R2, c[3], c[0], R1]
      : [c[0], c[1], R1, c[1], c[2], R2, c[1], R2, R1, c[2], c[3], R2, c[3], c[0], R1, c[3], R1, R2];
    const geo = new THREE.BufferGeometry().setFromPoints(tris);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, M.roof);
    m.castShadow = true;
    g.add(m);
    top = z0 + rise;
  }

  const box = new THREE.Box3().setFromObject(g);
  if (box.isEmpty()) box.set(new THREE.Vector3(-100, 0, -100), new THREE.Vector3(100, 100, 100));
  return { group: g, box };
}
