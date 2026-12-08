// Stair calculator (2024 IRC R311.7 values, advisory).
import type { Stair, FlagSeverity } from '../types';
import { CODE } from '../defaults';
import { formatFtIn, formatInches } from '../units';

export interface StairCalc {
  totalRise: number;
  risers: number;
  riserHeight: number;
  treads: number;
  treadDepth: number;
  totalRun: number;
  width: number;
  available: number; // footprint length in the direction of travel
  messages: { severity: FlagSeverity; code: string; text: string }[];
}

export function computeStair(st: Stair, rect: { x1: number; y1: number; x2: number; y2: number }, totalRise: number): StairCalc {
  const along = st.dir === 'up' || st.dir === 'down' ? rect.y2 - rect.y1 : rect.x2 - rect.x1;
  const across = st.dir === 'up' || st.dir === 'down' ? rect.x2 - rect.x1 : rect.y2 - rect.y1;
  const width = st.width ?? across;
  const risers = Math.max(1, Math.ceil(totalRise / CODE.stairMaxRiser - 1e-9));
  const riserHeight = totalRise / risers;
  const treads = risers - 1;
  const treadDepth = Math.max(st.treadDepth || 10.5, 1);
  const totalRun = treads * treadDepth;
  const messages: StairCalc['messages'] = [];
  const label = st.label ? ` (${st.label})` : '';
  messages.push({
    severity: 'info',
    code: 'calc',
    text: `Stair${label}: rise ${formatFtIn(totalRise)} = ${risers} risers at ${formatInches(riserHeight, 16)}, ${treads} treads at ${formatInches(treadDepth)}, total run ${formatFtIn(totalRun)}.`,
  });
  if (st.shape === 'straight' && totalRun > along + 1)
    messages.push({
      severity: 'warning',
      code: 'run',
      text: `Stair${label} needs a run of ${formatFtIn(totalRun)} but the sketched footprint is ${formatFtIn(along)} (${formatFtIn(totalRun - along)} short). Lengthen it or use an L- or U-shaped stair with a landing.`,
    });
  if (width < CODE.stairMinWidth)
    messages.push({ severity: 'warning', code: 'width', text: `Stair${label} width ${formatFtIn(width)} is under the ${CODE.stairMinWidth}" minimum (IRC R311.7.1).` });
  if (treadDepth < CODE.stairMinTread)
    messages.push({ severity: 'warning', code: 'tread', text: `Tread depth ${formatInches(treadDepth)} is under the 10" minimum (IRC R311.7.5.2).` });
  return { totalRise, risers, riserHeight, treads, treadDepth, totalRun, width, available: along, messages };
}
