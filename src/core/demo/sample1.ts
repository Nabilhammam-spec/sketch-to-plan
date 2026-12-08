// Hand-made recognition of samples/1.jpg (1500 x 2000 px), written in pixels and converted to
// the 0..1000 frame the AI uses. Used by tests and by the offline demo project.
import type { PlanRecognition } from '../ai/schemas';

const W = 1500,
  H = 2000;
const X = (px: number) => (px / W) * 1000;
const Y = (py: number) => (py / H) * 1000;

type Wl = [string, number, number, number, number, 'exterior' | 'interior' | 'low-wall'];
const walls: Wl[] = [
  ['w1', 197, 397, 520, 397, 'exterior'],
  ['w2', 520, 397, 520, 336, 'exterior'],
  ['w3', 520, 336, 1338, 336, 'exterior'],
  ['w4', 1338, 336, 1338, 1345, 'exterior'],
  ['w5', 1338, 1345, 197, 1345, 'exterior'],
  ['w6', 197, 1345, 197, 397, 'exterior'],
  ['w7', 945, 336, 945, 640, 'interior'],
  ['w8', 1005, 336, 1005, 772, 'interior'],
  ['w9', 650, 640, 1005, 640, 'interior'],
  ['w10', 650, 640, 650, 772, 'interior'],
  ['w11', 795, 640, 795, 772, 'interior'],
  ['w12', 650, 772, 1005, 772, 'interior'],
  ['w13', 1108, 607, 1338, 607, 'interior'],
  ['w14', 1108, 607, 1108, 772, 'interior'],
  ['w15', 1005, 772, 1338, 772, 'interior'],
  ['w16', 1085, 772, 1085, 995, 'interior'],
  ['w17', 990, 995, 1338, 995, 'interior'],
  ['w18', 990, 880, 990, 1345, 'interior'],
  ['w19', 795, 880, 990, 880, 'interior'],
  ['w20', 795, 880, 795, 1345, 'interior'],
  ['w21', 795, 1095, 990, 1095, 'interior'],
  ['w22', 650, 708, 795, 708, 'interior'],
  ['w23', 712, 878, 712, 1240, 'low-wall'],
];

type Op = [string, 'door' | 'window' | 'opening', string, number, number, number, 'start' | 'end' | 'none', 'left' | 'right' | 'none', string | null];
// wall, kind, style, cx, cy, width(px along wall), hinge, swing side, size text
const openings: Op[] = [
  ['w3', 'door', 'swing', 882, 336, 70, 'start', 'right', null], // front entry
  ['w5', 'window', 'double-hung', 350, 1345, 180, 'none', 'none', null],
  ['w5', 'door', 'swing', 750, 1345, 70, 'end', 'right', null], // rear door
  ['w18', 'door', 'swing', 990, 1300, 52, 'end', 'right', null], // M bath (w18 runs downward; right = image left... west)
  ['w17', 'door', 'swing', 1037, 995, 58, 'start', 'right', null], // M bed from hall (swings down)
  ['w16', 'door', 'swing', 1085, 815, 58, 'start', 'left', null], // bed 2 (w16 runs down; left = east)
  ['w15', 'door', 'swing', 1045, 772, 55, 'start', 'left', null], // bed 1 (swings up)
  ['w14', 'door', 'swing', 1108, 690, 52, 'start', 'left', null], // bath 2
  ['w9', 'door', 'bifold', 975, 640, 45, 'none', 'right', null], // top closet
  ['w10', 'door', 'swing', 650, 740, 44, 'start', 'left', null], // pantry
  ['w12', 'door', 'swing', 900, 772, 52, 'end', 'left', null], // hall bath (swings up)
  ['w18', 'door', 'bifold', 990, 937, 55, 'none', 'right', null], // mid closet from hall
  ['w22', 'door', 'swing', 720, 708, 44, 'end', 'left', null], // storage
  ['w3', 'window', 'double-hung', 1170, 336, 66, 'none', 'none', null],
  ['w3', 'window', 'double-hung', 680, 336, 110, 'none', 'none', null],
  ['w1', 'window', 'double-hung', 360, 397, 110, 'none', 'none', null],
  ['w4', 'window', 'double-hung', 1338, 470, 66, 'none', 'none', null],
  ['w4', 'window', 'double-hung', 1338, 880, 66, 'none', 'none', null],
  ['w4', 'window', 'double-hung', 1338, 1050, 66, 'none', 'none', null],
  ['w4', 'window', 'double-hung', 1338, 1282, 66, 'none', 'none', null],
  ['w4', 'window', 'fixed', 1338, 690, 44, 'none', 'none', null],
  ['w5', 'window', 'double-hung', 1160, 1345, 66, 'none', 'none', null],
  ['w5', 'window', 'fixed', 900, 1345, 55, 'none', 'none', null],
  ['w6', 'window', 'double-hung', 197, 620, 90, 'none', 'none', null],
  ['w6', 'window', 'double-hung', 197, 880, 90, 'none', 'none', null],
];

type Dm = [string, number, number, number, number, 'horizontal' | 'vertical', 'overall' | 'chain' | 'room-size' | 'opening' | 'other', number, number];
const dims: Dm[] = [
  [`46'`, 1380, 330, 1380, 1352, 'vertical', 'overall', 1395, 940],
  [`12'2"`, 812, 345, 812, 636, 'vertical', 'other', 812, 530],
  [`15'`, 613, 345, 613, 704, 'vertical', 'other', 613, 515],
  [`23'4"`, 212, 985, 709, 985, 'horizontal', 'other', 430, 990],
  [`25'3"`, 655, 776, 655, 1338, 'vertical', 'other', 650, 975],
  [`3'`, 715, 1385, 785, 1385, 'horizontal', 'opening', 765, 1385],
];

export const SAMPLE1_SIZE = { width: W, height: H };

export const sample1: PlanRecognition = {
  walls: walls.map(([id, x1, y1, x2, y2, kind]) => ({ id, x1: X(x1), y1: Y(y1), x2: X(x2), y2: Y(y2), kind, label: null })),
  openings: openings.map(([wallId, kind, style, cx, cy, w, hinge, swingSide, sizeText]) => {
    const wl = walls.find((q) => q[0] === wallId)!;
    const horiz = Math.abs(wl[2] - wl[4]) < Math.abs(wl[1] - wl[3]);
    return { wallId, kind, style: style as never, x: X(cx), y: Y(cy), width: horiz ? X(w) : Y(w), hinge, swingSide, sizeText };
  }),
  rooms: [
    { name: 'Closet', x: X(975), y: Y(490), textW: 20, textH: 60 },
    { name: 'Bed 1', x: X(1220), y: Y(470), textW: 30, textH: 50 },
    { name: 'Bath', x: X(1215), y: Y(690), textW: 30, textH: 30 },
    { name: 'Bath', x: X(890), y: Y(705), textW: 30, textH: 30 },
    { name: 'Pantry', x: X(720), y: Y(742), textW: 30, textH: 15 },
    { name: 'Storage', x: X(720), y: Y(674), textW: 30, textH: 15 },
    { name: 'Bed 2', x: X(1210), y: Y(880), textW: 30, textH: 50 },
    { name: 'Closet', x: X(880), y: Y(980), textW: 30, textH: 50 },
    { name: 'M. Bed', x: X(1220), y: Y(1170), textW: 30, textH: 60 },
    { name: 'M. Bath', x: X(890), y: Y(1240), textW: 30, textH: 60 },
    { name: 'Living', x: X(420), y: Y(800), textW: 40, textH: 20 },
    { name: 'Kitchen', x: X(450), y: Y(1260), textW: 40, textH: 20 },
  ],
  fixtures: [
    { kind: 'toilet', x: X(1300), y: Y(650), width: X(38), depth: Y(52), front: 'left', label: null },
    { kind: 'tub', x: X(1180), y: Y(740), width: X(110), depth: Y(58), front: 'up', label: null },
    { kind: 'toilet', x: X(970), y: Y(700), width: X(38), depth: Y(52), front: 'left', label: null },
    { kind: 'vanity', x: X(830), y: Y(700), width: Y(55), depth: X(40), front: 'right', label: null },
    { kind: 'double-vanity', x: X(815), y: Y(1180), width: Y(120), depth: X(40), front: 'right', label: null },
    { kind: 'toilet', x: X(830), y: Y(1300), width: Y(38), depth: X(52), front: 'right', label: null },
    { kind: 'shower', x: X(955), y: Y(1130), width: X(66), depth: Y(66), front: 'down', label: null },
    { kind: 'refrigerator', x: X(240), y: Y(1090), width: Y(66), depth: X(55), front: 'right', label: null },
    { kind: 'range', x: X(237), y: Y(1210), width: Y(55), depth: X(48), front: 'right', label: null },
    { kind: 'kitchen-sink', x: X(350), y: Y(1315), width: X(60), depth: Y(40), front: 'up', label: null },
    { kind: 'island', x: X(436), y: Y(1152), width: X(177), depth: Y(105), front: 'down', label: null },
    { kind: 'shelving', x: X(960), y: Y(940), width: Y(120), depth: X(30), front: 'left', label: null },
    { kind: 'closet-rod', x: X(975), y: Y(500), width: Y(260), depth: X(44), front: 'left', label: null },
  ],
  cabinets: [
    { tier: 'base', x1: X(204), y1: Y(1128), x2: X(204), y2: Y(1338), depth: X(44), front: 'right', label: null },
    { tier: 'base', x1: X(204), y1: Y(1338), x2: X(455), y2: Y(1338), depth: Y(44), front: 'up', label: null },
    { tier: 'tall', x1: X(455), y1: Y(1338), x2: X(515), y2: Y(1338), depth: Y(44), front: 'up', label: 'Pantry' },
  ],
  stairs: [{ x1: X(712), y1: Y(878), x2: X(795), y2: Y(1240), upDirection: 'up', label: 'Down', treadCount: 13 }],
  dimensions: dims.map(([text, x1, y1, x2, y2, orientation, kind, tx, ty]) => ({
    text,
    x1: X(x1),
    y1: Y(y1),
    x2: X(x2),
    y2: Y(y2),
    orientation,
    kind,
    textX: X(tx),
    textY: Y(ty),
    textW: 15,
    textH: 30,
  })),
  notes: [{ text: 'Window', x: X(410), y: Y(1420), textW: 40, textH: 20, leaderX: X(350), leaderY: Y(1350) }],
  siteAreas: [],
  scale: { writtenScale: null, gridSquareSize: null, gridSquareFeet: null },
};
