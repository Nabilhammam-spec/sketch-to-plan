// App state: the project (with undo/redo), selection, view and background-job status.
import { create } from 'zustand';
import type { Project, Drawing, ProjectSettings, ProjectInfo } from '@core/types';
import { newProject } from '@core/defaults';

export type View = 'review' | 'sheets' | '3d';
export type SelKind = 'wall' | 'node' | 'opening' | 'dim' | 'room' | 'fixture' | 'cabinet' | 'stair' | 'note' | 'site' | 'ddim' | 'dlabel' | 'dprim' | 'drawing';
export interface Selection {
  kind: SelKind;
  id: string;
}
export type Tool = 'select' | 'wall' | 'door' | 'window' | 'dim' | 'room' | 'note';

export interface Job {
  id: string;
  label: string;
  progress: number; // 0..1
  detail?: string;
  error?: string;
  cancel?: () => void;
}

export interface AlertAction {
  label: string;
  primary?: boolean;
  run?: () => void;
}
export interface Alert {
  title: string;
  message: string;
  detail?: string;
  actions: AlertAction[];
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'ok';
}

const clone = <T,>(o: T): T => {
  if (o === null || typeof o !== 'object') return o;
  if (Array.isArray(o)) return o.map(clone) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) out[k] = clone(v);
  return out as T;
};

const DEFAULTS_KEY = 's2p.defaults.v1';
export function loadDefaults(): { settings?: Partial<ProjectSettings>; info?: Partial<ProjectInfo> } {
  try {
    return JSON.parse(localStorage.getItem(DEFAULTS_KEY) ?? '{}');
  } catch {
    return {};
  }
}
export function saveDefaults(settings: ProjectSettings, info: ProjectInfo) {
  const { name: _n, address: _a, client: _c, revisions: _r, date: _d, ...firm } = info;
  localStorage.setItem(DEFAULTS_KEY, JSON.stringify({ settings, info: firm }));
}
export function freshProject(): Project {
  const p = newProject();
  const d = loadDefaults();
  if (d.settings) p.settings = { ...p.settings, ...d.settings };
  if (d.info) p.info = { ...p.info, ...d.info };
  p.info.date = new Date().toISOString().slice(0, 10);
  return p;
}

interface State {
  project: Project;
  path: string | null;
  dirty: boolean;
  past: Project[];
  future: Project[];
  view: View;
  drawingId: string | null;
  selection: Selection | null;
  tool: Tool;
  showSketch: boolean;
  sketchOpacity: number;
  jobs: Job[];
  toasts: Toast[];
  dialog: null | 'import' | 'settings' | 'about' | 'readcheck';
  settingsTab: 'ai' | 'drawing' | 'titleblock' | 'walls';
  alert: Alert | null;
  zoomFitTick: number;
  focus: { x: number; y: number; tick: number } | null;

  setProject(p: Project, path?: string | null): void;
  update(fn: (p: Project) => void, opts?: { coalesce?: string }): void;
  updateDrawing(id: string, fn: (d: Drawing) => void, opts?: { coalesce?: string }): void;
  undo(): void;
  redo(): void;
  markSaved(path: string): void;
  setView(v: View): void;
  setDrawing(id: string | null): void;
  select(s: Selection | null): void;
  setTool(t: Tool): void;
  set(p: Partial<State>): void;
  job(j: Job): void;
  endJob(id: string): void;
  toast(text: string, kind?: Toast['kind']): void;
}

let lastCoalesce: { key: string; at: number } | null = null;
let toastN = 0;

export const useStore = create<State>((set, get) => ({
  project: freshProject(),
  path: null,
  dirty: false,
  past: [],
  future: [],
  view: 'review',
  drawingId: null,
  selection: null,
  tool: 'select',
  showSketch: true,
  sketchOpacity: 0.35,
  jobs: [],
  toasts: [],
  dialog: null,
  settingsTab: 'ai',
  alert: null,
  zoomFitTick: 0,
  focus: null,

  setProject(p, path = null) {
    set({ project: p, path, dirty: false, past: [], future: [], drawingId: p.drawings[0]?.id ?? null, selection: null, zoomFitTick: get().zoomFitTick + 1 });
  },
  update(fn, opts) {
    const cur = get().project;
    const next = clone(cur);
    fn(next);
    const now = Date.now();
    const merge = opts?.coalesce && lastCoalesce && lastCoalesce.key === opts.coalesce && now - lastCoalesce.at < 1200;
    lastCoalesce = opts?.coalesce ? { key: opts.coalesce, at: now } : null;
    set({ project: next, dirty: true, past: merge ? get().past : [...get().past.slice(-99), cur], future: [] });
  },
  updateDrawing(id, fn, opts) {
    get().update((p) => {
      const d = p.drawings.find((x) => x.id === id);
      if (d) fn(d);
    }, opts);
  },
  undo() {
    const { past, project, future } = get();
    if (!past.length) return;
    lastCoalesce = null;
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], dirty: true });
  },
  redo() {
    const { past, project, future } = get();
    if (!future.length) return;
    lastCoalesce = null;
    set({ project: future[0], future: future.slice(1), past: [...past, project], dirty: true });
  },
  markSaved(path) {
    set({ path, dirty: false });
  },
  setView(v) {
    set({ view: v });
  },
  setDrawing(id) {
    set({ drawingId: id, selection: null, focus: null, zoomFitTick: get().zoomFitTick + 1 });
  },
  select(s) {
    set({ selection: s });
  },
  setTool(t) {
    set({ tool: t });
  },
  set(p) {
    set(p);
  },
  job(j) {
    set({ jobs: [...get().jobs.filter((x) => x.id !== j.id), j] });
  },
  endJob(id) {
    set({ jobs: get().jobs.filter((x) => x.id !== id) });
  },
  toast(text, kind = 'info') {
    const id = ++toastN;
    set({ toasts: [...get().toasts, { id, text, kind }] });
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), kind === 'error' ? 9000 : 4500);
  },
}));

export function activeDrawing(): Drawing | undefined {
  const s = useStore.getState();
  return s.project.drawings.find((d) => d.id === s.drawingId);
}
