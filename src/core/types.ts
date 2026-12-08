// Sketch-to-Plan core data model.
// All lengths are inches. Plan coordinates: x to the right, y DOWN (same as the sketch image).

export type ID = string;

export interface Pt {
  x: number;
  y: number;
}

export type Provenance = 'ai' | 'user' | 'rule';

export interface Prov {
  source: Provenance;
  confidence: number; // 0..1
}

// ---------------------------------------------------------------- wall types

export type Material =
  | 'gypsum'
  | 'stud'
  | 'stud-insulated'
  | 'sheathing'
  | 'wrb'
  | 'air'
  | 'brick'
  | 'siding'
  | 'concrete'
  | 'cmu';

export interface WallLayer {
  material: Material;
  thickness: number;
  label: string;
}

export interface WallType {
  id: ID;
  name: string; // tag text, e.g. "A"
  description: string;
  exterior: boolean;
  // layers listed from the EXTERIOR (or side 1) face to the INTERIOR face
  layers: WallLayer[];
}

// ---------------------------------------------------------------- plan entities

export interface PlanNode {
  id: ID;
  hx: number; // weak hint position (sketch estimate)
  hy: number;
  x: number; // solved position
  y: number;
  // hint set exactly by the user on that axis (a moved wall): not rounded to whole inches
  placedX?: boolean;
  placedY?: boolean;
}

export type WallKind = 'wall' | 'low-wall' | 'separator';

export interface Wall {
  id: ID;
  a: ID;
  b: ID;
  kind: WallKind;
  typeId: ID;
  exterior: boolean; // derived from topology unless exteriorLocked
  exteriorLocked?: boolean;
  typeLocked?: boolean;
  height?: number; // overrides level ceiling height
  label?: string; // e.g. "2x6" as written
  prov: Prov;
}

export type DoorStyle = 'swing' | 'double' | 'pocket' | 'bifold' | 'sliding' | 'barn' | 'garage' | 'cased-opening';
export type WindowStyle = 'fixed' | 'slider' | 'casement' | 'single-hung' | 'double-hung' | 'awning';

export interface Opening {
  id: ID;
  wallId: ID;
  kind: 'door' | 'window';
  style: DoorStyle | WindowStyle;
  t: number; // relative position of centre along wall (0..1 from node a)
  offset?: number; // absolute centre offset from node a (inches) when fixed
  width: number;
  height: number;
  sill: number; // sill height (0 for doors)
  hinge: 'a' | 'b'; // which jamb the hinge is on (toward node a or b)
  swing: 1 | -1; // which side of the wall the door swings to (+1 = left normal of a->b)
  mark: string;
  sizeText?: string;
  prov: Prov;
}

export interface RoomLabel {
  id: ID;
  name: string;
  hx: number;
  hy: number;
  ceilingHeight?: number;
  prov: Prov;
}

export type FixtureKind =
  | 'toilet'
  | 'sink'
  | 'vanity'
  | 'double-vanity'
  | 'tub'
  | 'freestanding-tub'
  | 'shower'
  | 'kitchen-sink'
  | 'range'
  | 'cooktop'
  | 'oven'
  | 'refrigerator'
  | 'dishwasher'
  | 'microwave'
  | 'washer'
  | 'dryer'
  | 'water-heater'
  | 'furnace'
  | 'fireplace'
  | 'island'
  | 'bench'
  | 'bed'
  | 'nightstand'
  | 'sofa'
  | 'chair'
  | 'table'
  | 'desk'
  | 'dresser'
  | 'shelving'
  | 'closet-rod'
  | 'column'
  | 'generic';

export interface Fixture {
  id: ID;
  kind: FixtureKind;
  hx: number; // centre hint
  hy: number;
  rotation: number; // degrees, 0 = back against a wall above (front faces +y / down)
  width: number;
  depth: number;
  label?: string;
  prov: Prov;
}

export type CabinetTier = 'base' | 'upper' | 'tall' | 'vanity' | 'island' | 'built-in';

export type CabinetUnitKind =
  | 'door'
  | 'drawers'
  | 'sink'
  | 'corner'
  | 'filler'
  | 'dishwasher'
  | 'range'
  | 'refrigerator'
  | 'open'
  | 'pantry';

export interface CabinetUnit {
  kind: CabinetUnitKind;
  width: number;
  label?: string;
}

export interface CabinetRun {
  id: ID;
  tier: CabinetTier;
  // back edge line (hints); cabinets extend `depth` to the side given by `side`
  ha: Pt;
  hb: Pt;
  side: 1 | -1; // +1 = left normal of a->b
  depth: number;
  height?: number;
  units: CabinetUnit[];
  autoLayout: boolean;
  label?: string;
  prov: Prov;
}

export type StairDir = 'up' | 'down' | 'left' | 'right';

export interface Stair {
  id: ID;
  // footprint rectangle hints (axis aligned)
  hx1: number;
  hy1: number;
  hx2: number;
  hy2: number;
  dir: StairDir; // direction of travel going UP, in plan
  goesDown: boolean; // label says DN/Down (stair goes down from this level)
  shape: 'straight' | 'L' | 'U';
  width?: number; // override; default = footprint short side
  treadDepth: number;
  totalRise?: number; // override; default from level floor-to-floor
  label?: string;
  prov: Prov;
}

export type DimFace = 'min' | 'max' | 'center';

export type DimRef =
  | { kind: 'wall'; id: ID; face: DimFace }
  | { kind: 'node'; id: ID }
  | { kind: 'opening'; id: ID; at: DimFace };

export type DimKind = 'overall' | 'chain' | 'room' | 'opening' | 'other';

export interface Dimension {
  id: ID;
  axis: 'x' | 'y'; // axis the dimension measures along
  from: DimRef;
  to: DimRef;
  value: number | null; // inches; null = unknown ("?")
  raw?: string; // text as read
  kind: DimKind;
  perpHint: number; // where the dimension line sits on the other axis (hint space)
  priority: number; // conflict resolution order: higher wins
  excluded?: boolean; // user chose to ignore it
  readingId?: ID;
  prov: Prov;
}

export interface Note {
  id: ID;
  text: string;
  hx: number;
  hy: number;
  leader?: { hx: number; hy: number };
  prov: Prov;
}

export type SiteKind = 'patio' | 'pool' | 'deck' | 'driveway' | 'landscape' | 'porch' | 'walk' | 'other';

export interface SiteArea {
  id: ID;
  kind: SiteKind;
  label?: string;
  pts: Pt[]; // hints
  prov: Prov;
}

export interface Plan {
  nodes: PlanNode[];
  walls: Wall[];
  openings: Opening[];
  rooms: RoomLabel[];
  fixtures: Fixture[];
  cabinetRuns: CabinetRun[];
  stairs: Stair[];
  dimensions: Dimension[];
  notes: Note[];
  site: SiteArea[];
}

// ---------------------------------------------------------------- 2D detail drawings (elevations, details)

export type LineStyle = 'solid' | 'dashed' | 'hidden' | 'thin' | 'heavy' | 'center';

export interface DPoint {
  id: ID;
  hx: number;
  hy: number;
}

export interface DPrim {
  id: ID;
  type: 'line' | 'rect' | 'circle' | 'ellipse' | 'polyline' | 'polygon';
  pts: ID[]; // line: 2, rect: 2 corners, circle/ellipse: centre + edge (rx, ry from bbox corner), poly: n
  style: LineStyle;
  fill?: 'none' | 'stone' | 'wood' | 'concrete' | 'glass' | 'solid';
  label?: string;
}

export interface DDim {
  id: ID;
  axis: 'x' | 'y' | 'diameter';
  from: ID; // point ids (for diameter: circle prim id in `from`)
  to: ID;
  value: number | null;
  raw?: string;
  perpHint: number;
  priority: number;
  excluded?: boolean;
  readingId?: ID;
}

export interface DLabel {
  id: ID;
  text: string;
  hx: number;
  hy: number;
  leader?: { hx: number; hy: number };
  kind: 'note' | 'title';
}

export interface Detail2D {
  points: DPoint[];
  prims: DPrim[];
  dims: DDim[];
  labels: DLabel[];
}

// ---------------------------------------------------------------- sketch + readings

export interface Reading {
  id: ID;
  text: string; // current accepted text
  original: string; // what the AI first read
  alternatives: string[];
  confidence: number;
  bbox: { x: number; y: number; w: number; h: number }; // pixels in the corrected sketch
  target: { kind: 'dimension' | 'ddim' | 'room' | 'opening' | 'note' | 'label'; id: ID };
  accepted: boolean;
}

export interface SketchImage {
  dataUrl: string; // corrected (flattened, rotated) image
  width: number;
  height: number;
  pxPerInch: number; // scale used to turn pixels into hint inches
  originalName?: string;
}

// ---------------------------------------------------------------- flags

export type FlagSeverity = 'error' | 'warning' | 'info';
export type FlagCode =
  | 'dim-conflict'
  | 'dim-estimated'
  | 'dim-unattached'
  | 'dim-unknown'
  | 'low-confidence-read'
  | 'code-check'
  | 'clearance'
  | 'topology'
  | 'stair'
  | 'opening'
  | 'ai-disagreement';

export interface FlagOption {
  label: string;
  action: FlagAction;
}

export type FlagAction =
  | { type: 'prefer-dim'; dimId: ID }
  | { type: 'exclude-dim'; dimId: ID }
  | { type: 'accept-estimate'; key: string }
  | { type: 'dismiss'; key: string }
  | { type: 'select'; id: ID };

export interface Flag {
  key: string; // stable key so dismissals survive re-solves
  drawingId: ID;
  severity: FlagSeverity;
  code: FlagCode;
  message: string;
  refs: ID[];
  at?: Pt; // plan position to zoom to
  options: FlagOption[];
}

// ---------------------------------------------------------------- drawings and project

export type DrawingKind = 'floor-plan' | 'enlarged-plan' | 'elevation' | 'detail' | 'site-plan';

export interface LevelInfo {
  order: number; // 0 = lowest
  ceilingHeight: number;
  floorFraming: number; // floor structure depth above this level's ceiling (to next floor)
  offset?: Pt; // plan shift (inches) that aligns this floor over the lowest floor (3D, elevations)
}

export interface Drawing {
  id: ID;
  name: string;
  kind: DrawingKind;
  sketch?: SketchImage;
  level?: LevelInfo; // floor plans
  plan?: Plan; // floor / enlarged / site plans
  detail?: Detail2D; // elevations and details
  readings: Reading[];
  dismissedFlags: string[];
  scaleOverride?: number; // paper inches per real inch
}

export type SheetSize = 'ARCH_D' | 'ARCH_C' | 'TABLOID' | 'LETTER';

export interface ProjectInfo {
  name: string;
  address: string;
  client: string;
  firmName: string;
  firmLine2: string;
  drawnBy: string;
  date: string;
  logoDataUrl?: string;
  revisions: { num: string; date: string; desc: string }[];
}

export interface ProjectSettings {
  sheetSize: SheetSize;
  detailLevel: 'clean' | 'detailed';
  exteriorFinish: 'siding' | 'brick';
  exteriorStud: '2x4' | '2x6';
  codeProfile: 'IRC-2024';
  dimTolerance: number; // inches
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  consistencyRuns: 1 | 2;
  automaticMode: boolean;
  windowHeadHeight: number;
  doorHeight: number;
}

export interface Project {
  version: 1;
  info: ProjectInfo;
  settings: ProjectSettings;
  wallTypes: WallType[];
  drawings: Drawing[];
  images3d?: { label: string; dataUrl: string }[];
}
