// Application shell: top bar, the three views (Review, Sheets, 3D), dialogs, jobs and toasts.
import { useEffect } from 'react';
import { useStore, type Tool } from '../store';
import { api } from '../api';
import { newProjectCmd, openProjectCmd, saveCmd, exportPdfCmd, exportDxfCmd, openDemo, deleteSelection } from '../actions';
import { Sidebar } from './Sidebar';
import { PlanCanvas } from './PlanCanvas';
import { Inspector } from './Inspector';
import { FlagsPanel } from './FlagsPanel';
import { ImportDialog } from './ImportDialog';
import { ReadCheck } from './ReadCheck';
import { SheetsView } from './SheetsView';
import { ThreeView } from './ThreeView';
import { SettingsDialog } from './SettingsDialog';
import { ErrorBoundary } from './ErrorBoundary';
import { reportUnexpected } from '../errors';

const TOOLS: { t: Tool; key: string; label: string; plan?: boolean }[] = [
  { t: 'select', key: 'V', label: 'Select' },
  { t: 'wall', key: 'W', label: 'Wall', plan: true },
  { t: 'door', key: 'D', label: 'Door', plan: true },
  { t: 'window', key: 'N', label: 'Window', plan: true },
  { t: 'dim', key: 'M', label: 'Dimension', plan: true },
  { t: 'room', key: 'R', label: 'Room', plan: true },
  { t: 'note', key: 'T', label: 'Note', plan: true },
];

const inField = () => {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
};

function runCommand(cmd: string) {
  try {
    const r = runCommandInner(cmd);
    if (r instanceof Promise) r.catch((e) => reportUnexpected(cmd, e));
  } catch (e) {
    reportUnexpected(cmd, e);
  }
}

function runCommandInner(cmd: string): unknown {
  const st = useStore.getState();
  switch (cmd) {
    case 'new':
      return newProjectCmd();
    case 'open':
      return openProjectCmd();
    case 'save':
      return saveCmd(false);
    case 'saveAs':
      return saveCmd(true);
    case 'import':
      return st.set({ dialog: 'import' });
    case 'demo':
      return openDemo();
    case 'exportPdf':
      return exportPdfCmd();
    case 'exportDxf':
      return exportDxfCmd();
    case 'settings':
      return st.set({ dialog: 'settings' });
    case 'about':
      return st.set({ dialog: 'about' });
    case 'undo':
      return inField() ? document.execCommand('undo') : st.undo();
    case 'redo':
      return inField() ? document.execCommand('redo') : st.redo();
    case 'delete':
      return inField() ? undefined : deleteSelection();
    case 'view:review':
      return st.setView('review');
    case 'view:sheets':
      return st.setView('sheets');
    case 'view:3d':
      return st.setView('3d');
    case 'zoomFit':
      return st.set({ zoomFitTick: st.zoomFitTick + 1 });
  }
}

export function App() {
  const view = useStore((s) => s.view);
  const dialog = useStore((s) => s.dialog);
  const project = useStore((s) => s.project);
  const drawingId = useStore((s) => s.drawingId);
  const dirty = useStore((s) => s.dirty);
  const path = useStore((s) => s.path);
  const past = useStore((s) => s.past.length);
  const future = useStore((s) => s.future.length);
  const jobs = useStore((s) => s.jobs);
  const toasts = useStore((s) => s.toasts);
  const tool = useStore((s) => s.tool);
  const showSketch = useStore((s) => s.showSketch);
  const sketchOpacity = useStore((s) => s.sketchOpacity);
  const drawing = project.drawings.find((d) => d.id === drawingId) ?? project.drawings[0];

  useEffect(() => {
    if (!drawingId && project.drawings[0]) useStore.getState().setDrawing(project.drawings[0].id);
  }, [drawingId, project.drawings]);

  // menu + file-open events from the main process
  useEffect(() => {
    const off1 = api.onMenu(runCommand);
    const off2 = api.onOpenFile((p) => openProjectCmd(p));
    return () => {
      off1();
      off2();
    };
  }, []);

  // window title
  useEffect(() => {
    const name = path ? path.split(/[\\/]/).pop() : project.info.name || 'Untitled';
    document.title = `${dirty ? '• ' : ''}${name} — Sketch to Plan`;
  }, [dirty, path, project.info.name]);

  // warn before closing with unsaved work
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (useStore.getState().dirty && useStore.getState().project.drawings.length) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, []);

  // autosave a few seconds after each change; offer to recover after a crash or forced close
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const unsub = useStore.subscribe((s, prev) => {
      if (s.project === prev.project || !s.dirty || !s.project.drawings.length) return;
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        api.autosaveWrite(useStore.getState().project).then((r) => {
          if (!r.ok) api.log('warn', `autosave failed: ${r.error}`);
        }, () => {});
      }, 4000);
    });
    api.autosaveRead().then(
      (a) => {
        if (!a || !a.project?.drawings?.length) return;
        const when = new Date(a.savedAt).toLocaleString();
        useStore.getState().set({
          alert: {
            title: 'Recover unsaved work?',
            message: `Sketch to Plan closed before "${a.project.info?.name || 'your project'}" was saved. A copy from ${when} was kept.`,
            actions: [
              {
                label: 'Recover it',
                primary: true,
                run: () => {
                  useStore.getState().setProject(a.project, null);
                  useStore.getState().set({ dirty: true });
                  useStore.getState().toast('Recovered. Use Save to keep it as a project file.', 'ok');
                },
              },
              { label: 'Discard', run: () => api.autosaveClear() },
            ],
          },
        });
      },
      () => {}
    );
    return () => {
      unsub();
      if (t) clearTimeout(t);
    };
  }, []);

  // keyboard
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const st = useStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !api.isElectron) {
        // in Electron the menu accelerators handle these
        const k = e.key.toLowerCase();
        const map: Record<string, string> = { z: e.shiftKey ? 'redo' : 'undo', y: 'redo', s: e.shiftKey ? 'saveAs' : 'save', o: 'open', i: 'import', '1': 'view:review', '2': 'view:sheets', '3': 'view:3d', '0': 'zoomFit', ',': 'settings' };
        if (map[k] && !(inField() && (k === 'z' || k === 'y'))) {
          e.preventDefault();
          runCommand(map[k]);
        }
        return;
      }
      if (mod || e.altKey || inField() || st.dialog) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelection();
        return;
      }
      if (st.view !== 'review') return;
      const t = TOOLS.find((x) => x.key === e.key.toUpperCase());
      if (t) st.setTool(t.t);
      else if (e.key.toLowerCase() === 's') st.set({ showSketch: !st.showSketch });
      else if (e.key.toLowerCase() === 'f') st.set({ zoomFitTick: st.zoomFitTick + 1 });
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  const set = useStore.getState().set;
  const alert = useStore((s) => s.alert);
  const closeDialog = () => set({ dialog: null });
  const isPlan = !!drawing?.plan;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">◩</span> Sketch to Plan
        </div>
        <div className="proj" title={path ?? 'Not saved yet'}>
          {project.info.name || 'Untitled'}
          {dirty && <span className="dot">•</span>}
        </div>
        <nav className="views">
          {(
            [
              ['review', 'Review'],
              ['sheets', 'Sheets'],
              ['3d', '3D'],
            ] as const
          ).map(([v, l]) => (
            <button key={v} className={view === v ? 'active' : ''} onClick={() => useStore.getState().setView(v)}>
              {l}
            </button>
          ))}
        </nav>
        <div className="grow" />
        <div className="jobs">
          {jobs.map((j) => (
            <div key={j.id} className="job" title={j.detail}>
              <div className="job-label">
                {j.label}
                {j.detail ? ` — ${j.detail}` : ''}
              </div>
              <div className="bar">
                <div style={{ width: `${Math.round(j.progress * 100)}%` }} />
              </div>
              {j.cancel && (
                <button className="ghost small" onClick={j.cancel} title="Cancel">
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
        <button className="small ghost" disabled={!past} onClick={() => useStore.getState().undo()} title="Undo (Ctrl+Z)">
          ↶
        </button>
        <button className="small ghost" disabled={!future} onClick={() => useStore.getState().redo()} title="Redo (Ctrl+Y)">
          ↷
        </button>
        <button className="small" onClick={() => openProjectCmd()}>
          Open
        </button>
        <button className="small" onClick={() => saveCmd(false)}>
          Save
        </button>
        <button className="small primary" onClick={() => set({ dialog: 'import' })}>
          Import sketches
        </button>
        <button className="small ghost" onClick={() => set({ dialog: 'settings' })} title="Settings">
          ⚙
        </button>
      </header>

      <main className="main">
        {view === 'review' && (
          <div className="review">
            <Sidebar />
            {drawing ? (
              <>
                <section className="center">
                  <div className="toolbar">
                    {TOOLS.filter((t) => !t.plan || isPlan).map((t) => (
                      <button key={t.t} className={tool === t.t ? 'active' : ''} onClick={() => useStore.getState().setTool(t.t)} title={`${t.label} (${t.key})`}>
                        {t.label}
                      </button>
                    ))}
                    <div className="sep" />
                    <label className="check small" title="Show the original sketch under the drawing (S)">
                      <input type="checkbox" checked={showSketch} onChange={(e) => set({ showSketch: e.target.checked })} /> sketch
                    </label>
                    <input type="range" min={0.05} max={0.9} step={0.05} value={sketchOpacity} disabled={!showSketch} onChange={(e) => set({ sketchOpacity: Number(e.target.value) })} />
                    <button className="small ghost" onClick={() => set({ zoomFitTick: useStore.getState().zoomFitTick + 1 })} title="Zoom to fit (F)">
                      Fit
                    </button>
                    <div className="grow" />
                    <button className="small" onClick={() => set({ dialog: 'readcheck' })}>
                      Read check
                    </button>
                  </div>
                  <ErrorBoundary key={drawing.id} area="the drawing">
                    <PlanCanvas drawing={drawing} />
                  </ErrorBoundary>
                </section>
                <aside className="right">
                  <ErrorBoundary area="the properties panel">
                    <Inspector drawing={drawing} />
                  </ErrorBoundary>
                  <ErrorBoundary area="the review list">
                    <FlagsPanel drawing={drawing} />
                  </ErrorBoundary>
                </aside>
              </>
            ) : (
              <div className="empty-state">
                <h2>Turn hand sketches into drawings</h2>
                <p className="muted">Photograph each sketch (one floor per photo), then import them. Written dimensions are read and drive the drawing; anything unclear is flagged for you to check.</p>
                <div className="btnrow centered">
                  <button className="primary" onClick={() => set({ dialog: 'import' })}>
                    Import sketch photos
                  </button>
                  <button onClick={() => openDemo()}>Open the demo project</button>
                  <button onClick={() => openProjectCmd()}>Open a project…</button>
                </div>
              </div>
            )}
          </div>
        )}
        {view === 'sheets' && (
          <ErrorBoundary area="the Sheets view">
            <SheetsView />
          </ErrorBoundary>
        )}
        {view === '3d' && (
          <ErrorBoundary area="the 3D view">
            <ThreeView />
          </ErrorBoundary>
        )}
      </main>

      {dialog === 'import' && (
        <ErrorBoundary area="the import window" onClose={closeDialog}>
          <ImportDialog />
        </ErrorBoundary>
      )}
      {dialog === 'readcheck' && (
        <ErrorBoundary area="Read check" onClose={closeDialog}>
          <ReadCheck />
        </ErrorBoundary>
      )}
      {dialog === 'settings' && (
        <ErrorBoundary area="Settings" onClose={closeDialog}>
          <SettingsDialog />
        </ErrorBoundary>
      )}
      {alert && (
        <div className="modal-back" style={{ zIndex: 80 }}>
          <div className="modal alert" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>{alert.title}</h2>
            </div>
            <p>{alert.message}</p>
            {alert.detail && <div className="alert-detail">{alert.detail}</div>}
            <div className="modal-foot">
              {alert.actions.map((a, i) => (
                <button
                  key={i}
                  className={a.primary ? 'primary' : ''}
                  autoFocus={a.primary}
                  onClick={() => {
                    set({ alert: null });
                    try {
                      a.run?.();
                    } catch (e) {
                      reportUnexpected(a.label, e);
                    }
                  }}>
                  {a.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {dialog === 'about' && (
        <div className="modal-back" onClick={() => set({ dialog: null })}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Sketch to Plan</h2>
            </div>
            <p>Turns photos of hand sketches into dimensioned floor plans, elevations, schedules and 3D views. Recognition uses Claude; everything else runs on this computer.</p>
            <p className="muted small">Code checks are advisory (2024 IRC) and do not replace review by a licensed professional.</p>
            <div className="modal-foot">
              <button className="primary" onClick={() => set({ dialog: null })}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
