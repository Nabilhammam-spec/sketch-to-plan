// User-level commands shared by the menu, toolbar and keyboard.
import type { Project, FlagAction, Drawing, Flag } from '@core/types';
import { solveAll, type Solved } from '@core/project';
import { renderSheetSet, SHEET_DIMS } from '@core/render/sheets';
import { DxfPainter } from '@core/render/painter';
import { renderPlan, SHEET_OPTS } from '@core/render/plan';
import { renderDetail } from '@core/render/detail';
import { demoProject } from '@core/demo/demo';
import { useStore, freshProject, saveDefaults } from './store';
import { api } from './api';

const cache = new WeakMap<Project, Solved>();
export function solvedFor(p: Project): Solved {
  let s = cache.get(p);
  if (!s) {
    s = solveAll(p);
    cache.set(p, s);
  }
  return s;
}
export function useSolved(): Solved {
  return solvedFor(useStore((s) => s.project));
}

export function allFlags(p: Project): Flag[] {
  const s = solvedFor(p);
  return [...[...s.plans.values()].flatMap((d) => d.flags), ...[...s.details.values()].flatMap((d) => d.flags)];
}

const confirmDiscard = () => {
  const st = useStore.getState();
  if (!st.dirty || !st.project.drawings.length) return true;
  if (!window.confirm('Discard unsaved changes to this project?')) return false;
  api.autosaveClear();
  return true;
};

export function newProjectCmd() {
  if (!confirmDiscard()) return;
  useStore.getState().setProject(freshProject());
}

async function imageAsDataUrl(url: string): Promise<string> {
  try {
    const r = await fetch(url);
    const b = await r.blob();
    return await new Promise((res) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.readAsDataURL(b);
    });
  } catch {
    return '';
  }
}

export async function openDemo() {
  if (!confirmDiscard()) return;
  const base = new URL('./samples/', window.location.href).href;
  const [s1, s8] = await Promise.all([imageAsDataUrl(base + '1.jpg'), imageAsDataUrl(base + '8.jpg')]);
  const p = demoProject({ s1, s8 });
  const def = freshProject();
  p.settings = { ...def.settings };
  useStore.getState().setProject(p);
  useStore.getState().toast('Demo project loaded from two of your sample sketches (hand-transcribed, no AI call).', 'ok');
}

export async function openProjectCmd(path?: string) {
  if (!confirmDiscard()) return;
  const r = await api.openProject(path);
  if (!r.ok) return useStore.getState().toast(`Could not open: ${r.error}`, 'error');
  if (!r.value) return;
  useStore.getState().setProject(r.value.project, r.value.path);
}

export async function saveCmd(saveAs = false) {
  const st = useStore.getState();
  const r = await api.saveProject(st.project, saveAs ? null : st.path);
  if (!r.ok) return st.toast(`Save failed: ${r.error}`, 'error');
  if (r.value) {
    st.markSaved(r.value);
    st.toast('Saved', 'ok');
    api.autosaveClear();
  }
  saveDefaults(st.project.settings, st.project.info);
}

export async function exportPdfCmd(opts = { includeIssues: false, include3d: true }) {
  const st = useStore.getState();
  const p = st.project;
  if (!p.drawings.length) return st.toast('Import a sketch first.', 'error');
  st.job({ id: 'pdf', label: 'Exporting PDF', progress: 0.3 });
  try {
    let svgs: string[];
    try {
      svgs = renderSheetSet(p, opts).svgs;
    } catch (e) {
      api.log('error', `sheet build: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
      return st.toast('The drawing set could not be built. Check the Review list for problems, or undo your last change, then try again.', 'error');
    }
    const [w, h] = SHEET_DIMS[p.settings.sheetSize];
    const r = await api.exportPdf(svgs, w, h, p.info.name || 'Drawings');
    if (!r.ok) st.toast(`PDF export failed: ${r.error}`, 'error');
    else if (r.value) {
      st.toast(`PDF saved (${svgs.length} sheets)`, 'ok');
      api.openPath(r.value);
    }
  } finally {
    st.endJob('pdf');
  }
}

export async function exportDxfCmd() {
  const st = useStore.getState();
  const p = st.project;
  const solved = solvedFor(p);
  const files: { name: string; content: string }[] = [];
  for (const d of p.drawings) {
    const pd = solved.plans.get(d.id);
    try {
      if (pd) {
        const dx = new DxfPainter(48);
        renderPlan(dx, p, d, pd, { ...SHEET_OPTS('clean'), autoExteriorDims: true });
        files.push({ name: `${d.name}.dxf`, content: dx.toString() });
      }
      const dd = solved.details.get(d.id);
      if (dd) {
        const dx = new DxfPainter(12);
        renderDetail(dx, d, dd);
        files.push({ name: `${d.name}.dxf`, content: dx.toString() });
      }
    } catch (e) {
      api.log('error', `dxf ${d.name}: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
      st.toast(`"${d.name}" could not be exported to DXF and was skipped.`, 'error');
    }
  }
  if (!files.length) return st.toast('Nothing to export yet.', 'error');
  const r = await api.exportFiles(files, 'Choose a folder for the DXF files');
  if (!r.ok) st.toast(`DXF export failed: ${r.error}`, 'error');
  else if (r.value) st.toast(`${files.length} DXF file(s) saved`, 'ok');
}

export function applyFlagAction(drawingId: string, a: FlagAction) {
  const st = useStore.getState();
  switch (a.type) {
    case 'prefer-dim':
      st.updateDrawing(drawingId, (d) => {
        const dims = d.plan?.dimensions ?? [];
        const ddims = d.detail?.dims ?? [];
        const max = Math.max(0, ...dims.map((x) => x.priority), ...ddims.map((x) => x.priority));
        const t = dims.find((x) => x.id === a.dimId) ?? ddims.find((x) => x.id === a.dimId);
        if (t) {
          t.priority = max + 10;
          t.excluded = false;
        }
      });
      break;
    case 'exclude-dim':
      st.updateDrawing(drawingId, (d) => {
        const t = d.plan?.dimensions.find((x) => x.id === a.dimId) ?? d.detail?.dims.find((x) => x.id === a.dimId);
        if (t) t.excluded = true;
      });
      break;
    case 'accept-estimate':
    case 'dismiss':
      st.updateDrawing(drawingId, (d) => {
        if (!d.dismissedFlags.includes(a.key)) d.dismissedFlags.push(a.key);
        if (a.key.startsWith('read:')) {
          const r = d.readings.find((x) => x.id === a.key.slice(5));
          if (r) r.accepted = true;
        }
      });
      break;
    case 'select': {
      if (st.drawingId !== drawingId) st.setDrawing(drawingId);
      selectById(drawingId, a.id);
      st.set({ view: 'review' });
      break;
    }
  }
}

/** Select an entity by id, working out what kind it is. */
export function selectById(drawingId: string, id: string) {
  const st = useStore.getState();
  const d = st.project.drawings.find((x) => x.id === drawingId);
  if (!d) return;
  const pl = d.plan;
  const kind = pl?.walls.some((w) => w.id === id)
    ? 'wall'
    : pl?.openings.some((o) => o.id === id)
      ? 'opening'
      : pl?.dimensions.some((o) => o.id === id)
        ? 'dim'
        : pl?.rooms.some((o) => o.id === id)
          ? 'room'
          : pl?.fixtures.some((o) => o.id === id)
            ? 'fixture'
            : pl?.cabinetRuns.some((o) => o.id === id)
              ? 'cabinet'
              : pl?.stairs.some((o) => o.id === id)
                ? 'stair'
                : pl?.notes.some((o) => o.id === id)
                  ? 'note'
                  : d.detail?.dims.some((o) => o.id === id)
                    ? 'ddim'
                    : d.detail?.labels.some((o) => o.id === id)
                      ? 'dlabel'
                      : null;
  if (kind) st.select({ kind, id });
}

export function deleteSelection() {
  const st = useStore.getState();
  const sel = st.selection;
  const did = st.drawingId;
  if (!sel || !did) return;
  st.updateDrawing(did, (d) => {
    const p = d.plan;
    if (p) {
      if (sel.kind === 'wall') {
        p.walls = p.walls.filter((w) => w.id !== sel.id);
        p.openings = p.openings.filter((o) => o.wallId !== sel.id);
        const used = new Set(p.walls.flatMap((w) => [w.a, w.b]));
        p.nodes = p.nodes.filter((n) => used.has(n.id));
        p.dimensions = p.dimensions.filter((x) => !(x.from.kind === 'wall' && x.from.id === sel.id) && !(x.to.kind === 'wall' && x.to.id === sel.id));
      }
      const drop = <T extends { id: string }>(arr: T[]) => arr.filter((x) => x.id !== sel.id);
      p.openings = drop(p.openings);
      p.dimensions = drop(p.dimensions);
      p.rooms = drop(p.rooms);
      p.fixtures = drop(p.fixtures);
      p.cabinetRuns = drop(p.cabinetRuns);
      p.stairs = drop(p.stairs);
      p.notes = drop(p.notes);
      p.site = drop(p.site);
    }
    if (d.detail) {
      d.detail.dims = d.detail.dims.filter((x) => x.id !== sel.id);
      d.detail.labels = d.detail.labels.filter((x) => x.id !== sel.id);
      d.detail.prims = d.detail.prims.filter((x) => x.id !== sel.id);
    }
  });
  st.select(null);
}

export function deleteDrawing(id: string) {
  const st = useStore.getState();
  const d = st.project.drawings.find((x) => x.id === id);
  if (!d || !window.confirm(`Remove "${d.name}" from the project? (Undo brings it back.)`)) return;
  st.update((p) => {
    p.drawings = p.drawings.filter((x) => x.id !== id);
  });
  if (st.drawingId === id) st.setDrawing(useStore.getState().project.drawings[0]?.id ?? null);
}

export function addDrawing(d: Drawing) {
  const st = useStore.getState();
  st.update((p) => {
    p.drawings.push(d);
  });
  st.setDrawing(d.id);
}
