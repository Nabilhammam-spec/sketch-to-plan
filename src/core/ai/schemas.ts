// Structured-output schemas for the recognition passes. Coordinates are normalised 0..1000
// over the image that was sent (x to the right, y down).
import { z } from 'zod';

const P = z.object({ x: z.number(), y: z.number() });

export const TriageSchema = z.object({
  sketchKind: z
    .enum(['floor-plan', 'enlarged-plan', 'elevation', 'detail', 'site-plan', 'other'])
    .describe('floor-plan: a whole floor of a building. enlarged-plan: one or a few rooms drawn larger (closet, bath, kitchen) with built-ins. elevation: a vertical view of cabinets/furniture/walls. detail: construction detail or mixed views. site-plan: building plus yard/pool/patios.'),
  rotationClockwise: z.enum(['0', '90', '180', '270']).describe('Clockwise rotation (degrees) to apply so that most of the handwriting reads upright.'),
  paperCorners: z
    .object({ topLeft: P, topRight: P, bottomRight: P, bottomLeft: P })
    .describe('Corners of the drawing sheet (the paper the sketch is on) in the ORIGINAL image, before rotation. If the sheet edges are not visible use the image corners.'),
  title: z.string().nullable().describe('Title written on the sketch, or a short descriptive name (e.g. "Second floor plan", "Powder room sink").'),
  gridPaper: z.boolean(),
  notes: z.string().describe('One sentence about anything unusual (tracing paper over a print, shadows, several views on one sheet).'),
});
export type Triage = z.infer<typeof TriageSchema>;

const Dim = z.object({
  text: z.string().describe('The dimension exactly as handwritten, e.g. 12\'-6", 25\'3", 14\', 30", 12x14, ?'),
  x1: z.number(),
  y1: z.number(),
  x2: z.number(),
  y2: z.number(),
  orientation: z.enum(['horizontal', 'vertical']).describe('Direction of the measured distance on the image.'),
  kind: z.enum(['overall', 'chain', 'room-size', 'opening', 'other']),
  textX: z.number(),
  textY: z.number(),
  textW: z.number().describe('Approximate width of the handwritten text box (same 0..1000 units).'),
  textH: z.number(),
});

export const PlanSchema = z.object({
  walls: z.array(
    z.object({
      id: z.string().describe('w1, w2, ...'),
      x1: z.number(),
      y1: z.number(),
      x2: z.number(),
      y2: z.number(),
      kind: z.enum(['exterior', 'interior', 'low-wall']),
      label: z.string().nullable().describe('Text written on/next to this wall about its construction, e.g. "2x6", "brick". null if none.'),
    })
  ),
  openings: z.array(
    z.object({
      wallId: z.string(),
      kind: z.enum(['door', 'window', 'opening']),
      style: z.enum(['swing', 'double', 'pocket', 'bifold', 'sliding', 'barn', 'garage', 'cased-opening', 'fixed', 'slider', 'casement', 'single-hung', 'double-hung', 'awning']),
      x: z.number().describe('Centre of the opening on the wall centreline.'),
      y: z.number(),
      width: z.number().describe('Opening width along the wall, same 0..1000 units.'),
      hinge: z.enum(['start', 'end', 'none']).describe('For swing doors: the jamb the hinge is on, relative to the wall direction (x1,y1)->(x2,y2).'),
      swingSide: z.enum(['left', 'right', 'none']).describe('Side of the wall the door leaf swings into, as seen walking from (x1,y1) to (x2,y2) on the image.'),
      sizeText: z.string().nullable().describe('Size written for this opening, e.g. "2868", "36\\"", "3050". null if none.'),
    })
  ),
  rooms: z.array(z.object({ name: z.string().describe('Room name exactly as written, e.g. "M. Bed", "Bath", "Pantry".'), x: z.number(), y: z.number(), textW: z.number(), textH: z.number() })),
  fixtures: z.array(
    z.object({
      kind: z.enum([
        'toilet', 'sink', 'vanity', 'double-vanity', 'tub', 'freestanding-tub', 'shower', 'kitchen-sink', 'range', 'cooktop', 'oven', 'refrigerator', 'dishwasher', 'microwave', 'washer', 'dryer', 'water-heater', 'furnace', 'fireplace', 'island', 'bench', 'bed', 'nightstand', 'sofa', 'chair', 'table', 'desk', 'dresser', 'shelving', 'closet-rod', 'column', 'generic',
      ]),
      x: z.number().describe('Centre.'),
      y: z.number(),
      width: z.number().describe('Size along its front, 0..1000 units.'),
      depth: z.number(),
      front: z.enum(['up', 'down', 'left', 'right']).describe('Direction the front of the item faces on the image (a toilet faces away from the wall it is on).'),
      label: z.string().nullable(),
    })
  ),
  cabinets: z.array(
    z.object({
      tier: z.enum(['base', 'upper', 'tall', 'vanity', 'island', 'built-in']).describe('upper = dashed wall cabinets above; built-in = closet drawers, shelving, bookcases, window seats.'),
      x1: z.number().describe('Back edge start (against the wall).'),
      y1: z.number(),
      x2: z.number(),
      y2: z.number(),
      depth: z.number().describe('Depth from back edge to front, 0..1000 units.'),
      front: z.enum(['up', 'down', 'left', 'right']),
      label: z.string().nullable().describe('e.g. "DWRS", "Shoes", "Pantry", "Books"'),
    })
  ),
  stairs: z.array(
    z.object({
      x1: z.number().describe('Footprint rectangle corner.'),
      y1: z.number(),
      x2: z.number(),
      y2: z.number(),
      upDirection: z.enum(['up', 'down', 'left', 'right']).describe('Image direction a person walks when climbing.'),
      label: z.string().nullable().describe('UP, DN, Down ...'),
      treadCount: z.number().nullable(),
    })
  ),
  dimensions: z.array(Dim),
  notes: z.array(
    z.object({
      text: z.string(),
      x: z.number(),
      y: z.number(),
      textW: z.number(),
      textH: z.number(),
      leaderX: z.number().nullable().describe('Where a leader line from the note points, if any.'),
      leaderY: z.number().nullable(),
    })
  ),
  siteAreas: z.array(
    z.object({
      kind: z.enum(['patio', 'pool', 'deck', 'driveway', 'landscape', 'porch', 'walk', 'other']),
      label: z.string().nullable(),
      points: z.array(P).describe('Outline corners in order.'),
    })
  ),
  scale: z.object({
    writtenScale: z.string().nullable().describe('A written scale such as 1/4" = 1\'-0" or "1 square = 1 ft", else null.'),
    gridSquareSize: z.number().nullable().describe('Size of one grid square in 0..1000 units if the paper is gridded.'),
    gridSquareFeet: z.number().nullable().describe('Real length represented by one grid square in feet, if it can be inferred (e.g. from dimensions), else null.'),
  }),
});
export type PlanRecognition = z.infer<typeof PlanSchema>;

export const DetailSchema = z.object({
  title: z.string().nullable(),
  views: z.array(z.object({ title: z.string(), x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() })).describe('Each separate view on the sheet (e.g. "Top view", "Front elevation") with its bounding box.'),
  primitives: z.array(
    z.object({
      type: z.enum(['line', 'rect', 'circle', 'ellipse', 'polyline', 'polygon']),
      points: z.array(P).describe('line: 2 ends. rect: 2 opposite corners. circle/ellipse: bounding-box corners. polyline/polygon: vertices.'),
      style: z.enum(['solid', 'dashed', 'hidden', 'thin', 'heavy', 'center']),
      fill: z.enum(['none', 'stone', 'wood', 'concrete', 'glass', 'solid']),
      label: z.string().nullable(),
    })
  ),
  dimensions: z.array(Dim),
  labels: z.array(
    z.object({
      text: z.string(),
      x: z.number(),
      y: z.number(),
      textW: z.number(),
      textH: z.number(),
      kind: z.enum(['note', 'title']),
      leaderX: z.number().nullable(),
      leaderY: z.number().nullable(),
    })
  ),
});
export type DetailRecognition = z.infer<typeof DetailSchema>;

export const ReadSchema = z.object({
  readings: z.array(
    z.object({
      index: z.number(),
      text: z.string().describe('Exact reading, using \' for feet and " for inches. "?" if the writer wrote a question mark.'),
      alternatives: z.array(z.string()).describe('Up to two other plausible readings, most likely first.'),
      confidence: z.number().describe('0..1'),
    })
  ),
});
export type ReadResult = z.infer<typeof ReadSchema>;
