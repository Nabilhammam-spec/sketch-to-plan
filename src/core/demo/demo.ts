// Offline demo project assembled from the hand-made fixtures (no AI call needed).
import type { Project } from '../types';
import { newProject } from '../defaults';
import { buildPlanDrawing, buildDetailDrawing } from '../build';
import { sample1, SAMPLE1_SIZE } from './sample1';
import { sample8, SAMPLE8_SIZE } from './sample8';

export function demoProject(images: { s1?: string; s8?: string } = {}): Project {
  const p = newProject();
  p.info = { ...p.info, name: 'Sample Residence', address: '123 Example Lane', client: 'Demo Client', firmName: 'Your Firm Name', firmLine2: 'Residential Design', drawnBy: 'S2P', date: '2026-12-08' };
  p.drawings.push(
    buildPlanDrawing(p, { kind: 'floor-plan', name: 'Second Floor', sketch: { dataUrl: images.s1 ?? '', ...SAMPLE1_SIZE, originalName: '1.jpg' }, plan: sample1, level: { order: 1, ceilingHeight: 96, floorFraming: 11.875 } })
  );
  p.drawings.push(buildDetailDrawing({ kind: 'elevation', name: 'Powder Room Sink', sketch: { dataUrl: images.s8 ?? '', ...SAMPLE8_SIZE, originalName: '8.jpg' }, detail: sample8 }));
  return p;
}
