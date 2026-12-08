// The bridge between the renderer and the Electron main process (window.s2p).
import type { Project } from './types';
import type { Triage, PlanRecognition, DetailRecognition, ReadResult } from './ai/schemas';

export type Img = { base64: string; mediaType: 'image/jpeg' | 'image/png' };
export type AiOpts = { model: string; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' };
export type Result<T> = { ok: true; value: T } | { ok: false; error: string; kind: string };

export interface S2PApi {
  platform: string;
  isElectron: boolean;
  keyStatus(): Promise<{ stored: boolean; encryption: boolean; env: boolean }>;
  setKey(key: string): Promise<Result<void>>;
  clearKey(): Promise<void>;
  testKey(model: string): Promise<Result<string>>;
  triage(img: Img, s: AiOpts): Promise<Result<Triage>>;
  plan(img: Img, kind: 'floor-plan' | 'enlarged-plan' | 'site-plan', hint: string, s: AiOpts): Promise<Result<PlanRecognition>>;
  detail(img: Img, hint: string, s: AiOpts): Promise<Result<DetailRecognition>>;
  read(crops: Img[], context: string[], s: AiOpts): Promise<Result<ReadResult>>;
  cancelAi(): Promise<void>;
  openImages(): Promise<{ name: string; dataUrl: string }[]>;
  openProject(path?: string): Promise<Result<{ path: string; project: Project } | null>>;
  saveProject(project: Project, path: string | null): Promise<Result<string | null>>;
  exportPdf(svgs: string[], pageW: number, pageH: number, defaultName: string): Promise<Result<string | null>>;
  exportFiles(files: { name: string; content: string }[], title: string): Promise<Result<string | null>>;
  openPath(p: string): Promise<void>;
  recent(): Promise<string[]>;
  onMenu(cb: (cmd: string) => void): () => void;
  onOpenFile(cb: (path: string) => void): () => void;
}
