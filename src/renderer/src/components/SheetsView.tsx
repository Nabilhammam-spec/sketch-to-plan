// The sheet set as it will print: thumbnails, a large preview, and export.
import { useMemo, useState } from 'react';
import type { SheetSize } from '@core/types';
import { renderSheetSet } from '@core/render/sheets';
import { useStore } from '../store';
import { exportPdfCmd, exportDxfCmd } from '../actions';

const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

export function SheetsView() {
  const project = useStore((s) => s.project);
  const [includeIssues, setIssues] = useState(false);
  const [include3d, set3d] = useState(true);
  const [sel, setSel] = useState(0);
  const [zoom, setZoom] = useState(false);
  const opts = useMemo(() => ({ includeIssues, include3d }), [includeIssues, include3d]);
  const res = useMemo(() => {
    try {
      return { ...renderSheetSet(project, opts), error: null as string | null };
    } catch (e) {
      console.error(e);
      return { svgs: [] as string[], sheets: [], flags: [], error: e instanceof Error ? e.message : String(e) };
    }
  }, [project, opts]);
  const urls = useMemo(() => res.svgs.map(svgUrl), [res]);
  const i = Math.min(sel, Math.max(0, urls.length - 1));
  const set = (fn: (p: typeof project) => void) => useStore.getState().update(fn);

  if (!project.drawings.length)
    return (
      <div className="empty-state">
        <h2>No sheets yet</h2>
        <p className="muted">Import a sketch, or open the demo project from the File menu, and the sheet set builds itself.</p>
        <button className="primary" onClick={() => useStore.getState().set({ dialog: 'import' })}>
          Import sketches
        </button>
      </div>
    );

  return (
    <div className="sheets">
      <div className="sheets-bar">
        <label className="field inline">
          <span>Sheet size</span>
          <select value={project.settings.sheetSize} onChange={(e) => set((p) => (p.settings.sheetSize = e.target.value as SheetSize))}>
            <option value="ARCH_D">ARCH D 36×24</option>
            <option value="ARCH_C">ARCH C 24×18</option>
            <option value="TABLOID">Tabloid 17×11</option>
            <option value="LETTER">Letter 11×8.5</option>
          </select>
        </label>
        <label className="field inline">
          <span>Walls</span>
          <select value={project.settings.detailLevel} onChange={(e) => set((p) => (p.settings.detailLevel = e.target.value as 'clean'))}>
            <option value="clean">Clean (solid poché)</option>
            <option value="detailed">Detailed (layers)</option>
          </select>
        </label>
        <label className="check small">
          <input type="checkbox" checked={include3d} onChange={(e) => set3d(e.target.checked)} /> 3D views {project.images3d?.length ? `(${project.images3d.length})` : '(none captured)'}
        </label>
        <label className="check small">
          <input type="checkbox" checked={includeIssues} onChange={(e) => setIssues(e.target.checked)} /> issues sheet
        </label>
        <div className="grow" />
        <button onClick={() => exportDxfCmd()}>Export DXF…</button>
        <button className="primary" onClick={() => exportPdfCmd(opts)}>
          Export PDF…
        </button>
      </div>
      {res.error && <div className="err pad">Could not build sheets: {res.error}</div>}
      <div className="sheets-body">
        <div className="sheet-thumbs">
          {urls.map((u, k) => (
            <div key={k} className={`sheet-thumb ${k === i ? 'active' : ''}`} onClick={() => setSel(k)}>
              <img src={u} alt="" />
              <div className="small">
                <b>{res.sheets[k]?.number}</b> {res.sheets[k]?.title}
              </div>
            </div>
          ))}
        </div>
        <div className={`sheet-preview ${zoom ? 'zoomed' : ''}`} onClick={() => setZoom(!zoom)} title={zoom ? 'Click to fit' : 'Click to zoom'}>
          {urls[i] && <img src={urls[i]} alt="" />}
        </div>
      </div>
    </div>
  );
}
