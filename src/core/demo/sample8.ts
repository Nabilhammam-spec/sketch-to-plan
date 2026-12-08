// Hand-made recognition of samples/8.jpg (powder room sink: side, front and top views), in pixels.
import type { DetailRecognition } from '../ai/schemas';

const W = 1500,
  H = 2000;
const X = (px: number) => (px / W) * 1000;
const Y = (py: number) => (py / H) * 1000;
const pt = (x: number, y: number) => ({ x: X(x), y: Y(y) });

type Prim = DetailRecognition['primitives'][number];
const line = (x1: number, y1: number, x2: number, y2: number, style: Prim['style'] = 'solid', fill: Prim['fill'] = 'none', label: string | null = null): Prim => ({ type: 'line', points: [pt(x1, y1), pt(x2, y2)], style, fill, label });
const rect = (x1: number, y1: number, x2: number, y2: number, style: Prim['style'] = 'solid', fill: Prim['fill'] = 'none', label: string | null = null): Prim => ({ type: 'rect', points: [pt(x1, y1), pt(x2, y2)], style, fill, label });
const circ = (cx: number, cy: number, r: number): Prim => ({ type: 'circle', points: [pt(cx - r, cy - r), pt(cx + r, cy + r)], style: 'solid', fill: 'none', label: null });

type D = DetailRecognition['dimensions'][number];
const dim = (text: string, x1: number, y1: number, x2: number, y2: number, orientation: D['orientation'], tx: number, ty: number): D => ({ text, x1: X(x1), y1: Y(y1), x2: X(x2), y2: Y(y2), orientation, kind: 'other', textX: X(tx), textY: Y(ty), textW: 20, textH: 15 });

export const SAMPLE8_SIZE = { width: W, height: H };

export const sample8: DetailRecognition = {
  title: 'Powder Room Sink',
  views: [
    { title: 'Side Elevation', x1: X(70), y1: Y(140), x2: X(790), y2: Y(1520) },
    { title: 'Front Elevation', x1: X(870), y1: Y(780), x2: X(1430), y2: Y(1520) },
    { title: 'Top View', x1: X(870), y1: Y(143), x2: X(1415), y2: Y(600) },
  ],
  primitives: [
    // side elevation
    line(72, 1515, 690, 1515, 'heavy'),
    rect(100, 143, 195, 1515, 'solid', 'none'),
    rect(195, 143, 222, 1515, 'solid', 'stone'),
    rect(232, 955, 638, 1278, 'heavy'),
    rect(316, 960, 570, 1085, 'hidden'),
    // front elevation
    line(870, 1515, 1430, 1515, 'heavy'),
    rect(870, 955, 1428, 1278, 'heavy'),
    line(940, 1090, 1352, 1090, 'hidden'),
    line(1352, 965, 1352, 1090, 'hidden'),
    rect(1128, 868, 1168, 955, 'solid'),
    rect(1135, 780, 1160, 868, 'solid'),
    // top view
    rect(870, 143, 1415, 500, 'heavy', 'stone'),
    rect(938, 230, 1352, 450, 'solid', 'none'),
    circ(1140, 335, 12),
    circ(1140, 180, 12),
  ],
  dimensions: [
    dim(`24"`, 232, 1355, 638, 1355, 'horizontal', 450, 1355),
    dim(`?`, 700, 955, 700, 1278, 'vertical', 700, 1100),
    dim(`34`, 778, 955, 778, 1515, 'vertical', 780, 1170),
    dim(`30"`, 870, 590, 1415, 590, 'horizontal', 1160, 590),
    dim(`24"`, 778, 143, 778, 500, 'vertical', 785, 325),
    dim(`22"`, 938, 420, 1352, 420, 'horizontal', 1160, 425),
    dim(`14"`, 990, 230, 990, 450, 'vertical', 990, 325),
    dim(`4"`, 870, 470, 938, 470, 'horizontal', 990, 480),
    dim(`4"`, 1352, 350, 1415, 350, 'horizontal', 1385, 350),
    dim(`6"`, 1280, 143, 1280, 230, 'vertical', 1280, 190),
  ],
  labels: [
    { text: 'Stone Slab', x: X(460), y: Y(440), textW: 60, textH: 15, kind: 'note', leaderX: X(222), leaderY: Y(605) },
    { text: 'Side Elevation', x: X(470), y: Y(1595), textW: 80, textH: 15, kind: 'title', leaderX: null, leaderY: null },
    { text: 'Front Elevation', x: X(1220), y: Y(1595), textW: 80, textH: 15, kind: 'title', leaderX: null, leaderY: null },
    { text: 'Top View', x: X(1110), y: Y(665), textW: 60, textH: 15, kind: 'title', leaderX: null, leaderY: null },
  ],
};
