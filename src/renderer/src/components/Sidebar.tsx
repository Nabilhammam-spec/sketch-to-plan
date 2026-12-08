// Left column: the drawings in the project, grouped by kind.
import type { Drawing, DrawingKind } from '@core/types';
import { useStore } from '../store';
import { deleteDrawing, useSolved } from '../actions';

const GROUPS: { kinds: DrawingKind[]; label: string }[] = [
  { kinds: ['site-plan'], label: 'Site' },
  { kinds: ['floor-plan'], label: 'Floor plans' },
  { kinds: ['enlarged-plan'], label: 'Enlarged plans' },
  { kinds: ['elevation', 'detail'], label: 'Elevations & details' },
];

export function Sidebar() {
  const drawings = useStore((s) => s.project.drawings);
  const current = useStore((s) => s.drawingId);
  const solved = useSolved();
  const flagCount = (d: Drawing) => {
    const f = solved.plans.get(d.id)?.flags ?? solved.details.get(d.id)?.flags ?? [];
    return f.filter((x) => x.severity !== 'info' && !d.dismissedFlags.includes(x.key)).length;
  };
  return (
    <aside className="sidebar">
      <div className="side-head">
        <h2>Drawings</h2>
        <button className="small primary" onClick={() => useStore.getState().set({ dialog: 'import' })} title="Import sketch photos (Ctrl+I)">
          + Import
        </button>
      </div>
      {!drawings.length && <p className="muted pad">No drawings yet. Import photos of your sketches, or open the demo from the File menu.</p>}
      {GROUPS.map((g) => {
        const list = drawings.filter((d) => g.kinds.includes(d.kind)).sort((a, b) => (a.level?.order ?? 0) - (b.level?.order ?? 0));
        if (!list.length) return null;
        return (
          <div key={g.label} className="side-group">
            <h4>{g.label}</h4>
            {list.map((d) => {
              const n = flagCount(d);
              return (
                <div key={d.id} className={`side-item ${d.id === current ? 'active' : ''}`} onClick={() => useStore.getState().setDrawing(d.id)}>
                  {d.sketch ? <img src={d.sketch.dataUrl} alt="" /> : <div className="thumb-empty" />}
                  <div className="side-text">
                    <div className="side-name">{d.name}</div>
                    <div className="side-sub">
                      {d.kind === 'floor-plan' ? `Level ${(d.level?.order ?? 0) + 1}` : d.kind.replace('-', ' ')}
                      {n > 0 && <span className="badge warn">{n}</span>}
                    </div>
                  </div>
                  <button
                    className="ghost small x"
                    title="Remove drawing"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteDrawing(d.id);
                    }}>
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        );
      })}
    </aside>
  );
}
