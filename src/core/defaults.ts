import type { FixtureKind, ProjectSettings, WallType, ProjectInfo, Project } from './types';

export const WSIDING = 0.75;

export function defaultWallTypes(): WallType[] {
  const stud = (s: '2x4' | '2x6', insulated: boolean) => ({
    material: insulated ? ('stud-insulated' as const) : ('stud' as const),
    thickness: s === '2x4' ? 3.5 : 5.5,
    label: `${s} WOOD STUDS @ 16" O.C.${insulated ? ' W/ BATT INSULATION' : ''}`,
  });
  const gyp = { material: 'gypsum' as const, thickness: 0.5, label: '1/2" GYPSUM BOARD' };
  const osb = { material: 'sheathing' as const, thickness: 0.4375, label: '7/16" OSB SHEATHING' };
  const wrb = { material: 'wrb' as const, thickness: 0.0625, label: 'WEATHER-RESISTIVE BARRIER' };
  const siding = { material: 'siding' as const, thickness: WSIDING, label: 'LAP SIDING' };
  const brick = { material: 'brick' as const, thickness: 3.625, label: '3 5/8" BRICK VENEER W/ GALV. TIES @ 16" O.C.' };
  const air = { material: 'air' as const, thickness: 1, label: '1" AIR SPACE' };
  return [
    { id: 'EXT-S4', name: 'A', description: '2x4 exterior wall, lap siding', exterior: true, layers: [siding, wrb, osb, stud('2x4', true), gyp] },
    { id: 'EXT-B4', name: 'B', description: '2x4 exterior wall, brick veneer', exterior: true, layers: [brick, air, wrb, osb, stud('2x4', true), gyp] },
    { id: 'EXT-S6', name: 'C', description: '2x6 exterior wall, lap siding', exterior: true, layers: [siding, wrb, osb, stud('2x6', true), gyp] },
    { id: 'EXT-B6', name: 'D', description: '2x6 exterior wall, brick veneer', exterior: true, layers: [brick, air, wrb, osb, stud('2x6', true), gyp] },
    { id: 'INT-4', name: '1', description: '2x4 interior partition', exterior: false, layers: [gyp, stud('2x4', false), gyp] },
    { id: 'INT-6', name: '2', description: '2x6 interior / plumbing wall', exterior: false, layers: [gyp, stud('2x6', false), gyp] },
  ];
}

export function wallThickness(t: WallType | undefined): number {
  if (!t) return 4.5;
  return t.layers.reduce((s, l) => s + l.thickness, 0);
}

export function defaultExteriorTypeId(s: ProjectSettings): string {
  return `EXT-${s.exteriorFinish === 'brick' ? 'B' : 'S'}${s.exteriorStud === '2x6' ? '6' : '4'}`;
}

export const FIXTURE_SIZES: Record<FixtureKind, [number, number]> = {
  toilet: [20, 28],
  sink: [20, 17],
  vanity: [36, 21],
  'double-vanity': [72, 21],
  tub: [60, 32],
  'freestanding-tub': [66, 32],
  shower: [36, 36],
  'kitchen-sink': [33, 22],
  range: [30, 26],
  cooktop: [30, 21],
  oven: [30, 24],
  refrigerator: [36, 30],
  dishwasher: [24, 24],
  microwave: [30, 15],
  washer: [27, 30],
  dryer: [27, 30],
  'water-heater': [24, 24],
  furnace: [30, 30],
  fireplace: [48, 20],
  island: [72, 36],
  bench: [48, 18],
  bed: [60, 80],
  nightstand: [20, 18],
  sofa: [84, 36],
  chair: [30, 30],
  table: [72, 36],
  desk: [48, 24],
  dresser: [60, 20],
  shelving: [36, 12],
  'closet-rod': [48, 24],
  column: [12, 12],
  generic: [24, 24],
};

export const FIXTURE_LABELS: Record<FixtureKind, string> = {
  toilet: 'Toilet',
  sink: 'Lavatory',
  vanity: 'Vanity',
  'double-vanity': 'Double vanity',
  tub: 'Bathtub',
  'freestanding-tub': 'Freestanding tub',
  shower: 'Shower',
  'kitchen-sink': 'Kitchen sink',
  range: 'Range',
  cooktop: 'Cooktop',
  oven: 'Wall oven',
  refrigerator: 'Refrigerator',
  dishwasher: 'Dishwasher',
  microwave: 'Microwave',
  washer: 'Washer',
  dryer: 'Dryer',
  'water-heater': 'Water heater',
  furnace: 'Furnace',
  fireplace: 'Fireplace',
  island: 'Island',
  bench: 'Bench',
  bed: 'Bed',
  nightstand: 'Nightstand',
  sofa: 'Sofa',
  chair: 'Chair',
  table: 'Table',
  desk: 'Desk',
  dresser: 'Dresser',
  shelving: 'Shelving',
  'closet-rod': 'Closet rod & shelf',
  column: 'Column',
  generic: 'Item',
};

export const PLUMBING: FixtureKind[] = ['toilet', 'sink', 'vanity', 'double-vanity', 'tub', 'freestanding-tub', 'shower', 'kitchen-sink', 'dishwasher', 'washer', 'water-heater'];
export const APPLIANCES: FixtureKind[] = ['range', 'cooktop', 'oven', 'refrigerator', 'dishwasher', 'microwave', 'washer', 'dryer', 'water-heater', 'furnace'];

export function classifyRoom(name: string): 'bath' | 'powder' | 'bed' | 'closet' | 'kitchen' | 'pantry' | 'laundry' | 'garage' | 'living' | 'hall' | 'stair' | 'other' {
  const n = name.toLowerCase();
  if (/powder|half ?bath|pwdr/.test(n)) return 'powder';
  if (/bath|\bba\b|shower|w\.?c/.test(n)) return 'bath';
  if (/closet|\bclo\b|\bwic\b|ward|dressing|linen|coat/.test(n)) return 'closet';
  if (/bed|\bbr\b|master|m\.? ?bed|suite|guest/.test(n)) return 'bed';
  if (/kitchen|\bkit\b/.test(n)) return 'kitchen';
  if (/pantry|pntry/.test(n)) return 'pantry';
  if (/laundry|utility|mud/.test(n)) return 'laundry';
  if (/garage/.test(n)) return 'garage';
  if (/hall|foyer|entry|corridor|gallery/.test(n)) return 'hall';
  if (/stair|down|\bup\b/.test(n)) return 'stair';
  if (/living|family|great|den|dining|office|study|media|game|bonus|sun/.test(n)) return 'living';
  return 'other';
}

export function defaultDoorWidth(roomName: string, exterior: boolean): number {
  if (exterior) return 36;
  switch (classifyRoom(roomName)) {
    case 'bath':
    case 'laundry':
      return 30;
    case 'powder':
      return 28;
    case 'closet':
    case 'pantry':
      return 24;
    case 'garage':
      return 32;
    default:
      return 32;
  }
}

export function defaultSettings(): ProjectSettings {
  return {
    sheetSize: 'ARCH_D',
    detailLevel: 'detailed',
    exteriorFinish: 'siding',
    exteriorStud: '2x4',
    codeProfile: 'IRC-2024',
    dimTolerance: 0.125,
    model: 'claude-opus-5-5',
    effort: 'high',
    consistencyRuns: 2,
    automaticMode: false,
    windowHeadHeight: 80,
    doorHeight: 80,
  };
}

export function defaultInfo(): ProjectInfo {
  return {
    name: 'New Project',
    address: '',
    client: '',
    firmName: '',
    firmLine2: '',
    drawnBy: '',
    date: new Date().toISOString().slice(0, 10),
    revisions: [],
  };
}

export function newProject(): Project {
  return { version: 1, info: defaultInfo(), settings: defaultSettings(), wallTypes: defaultWallTypes(), drawings: [] };
}

/** 2024 IRC values used by the advisory code checks. */
export const CODE = {
  stairMaxRiser: 7.75,
  stairMinTread: 10,
  stairMinWidth: 36,
  stairMinHeadroom: 80,
  handrailMin: 34,
  handrailMax: 38,
  landingMinDepth: 36,
  toiletSideClear: 15,
  toiletFrontClear: 21,
  showerMinSide: 30,
  showerMinArea: 900,
  habitableMinArea: 70 * 144,
  habitableMinDim: 84,
  hallMinWidth: 36,
  egressDoorMinWidth: 36,
};
