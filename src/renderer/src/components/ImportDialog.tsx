// Import sketch photos: pick files, let the AI triage each one (kind, rotation, paper corners),
// adjust anything, then read them. Reading runs in the background with progress in the top bar.
import { useEffect, useRef, useState } from 'react';
import type { DrawingKind } from '@core/types';
import { floorsOf } from '@core/project';
import { useStore } from '../store';
import { api } from '../api';
import { addDrawing } from '../actions';
import { triageItem, recognizeItem, resolvedKind, type ImportItem, type KindChoice } from '../pipeline';
import { loadImage, type Quad } from '../imageprep';

const KIND_LABEL: Record<KindChoice, string> = {
  auto: 'Detect automatically',
  'floor-plan': 'Floor plan (one whole floor)',
  'enlarged-plan': 'Enlarged plan (rooms with built-ins)',
  'site-plan': 'Site plan',
  elevation: 'Elevation (cabinets, walls)',
  detail: 'Detail',
};

let nid = 0;
const THUMB = 1400;

async function newItem(name: string, dataUrl: string): Promise<ImportItem> {
  const im = await loadImage(dataUrl);
  const s = Math.min(1, THUMB / Math.max(im.naturalWidth, im.naturalHeight));
  return { id: `imp${++nid}`, name, dataUrl, kind: 'auto', title: '', hint: '', levelOrder: null, status: 'new', imgW: Math.round(im.naturalWidth * s), imgH: Math.round(im.naturalHeight * s), quad: null, rotation: 0 };
}

/** Read the given items in the background, adding each drawing as it finishes. */
export async function runRecognition(items: ImportItem[]) {
  const st = useStore.getState();
  const signal = { cancelled: false };
  let added = 0;
  // floors without an explicit level go above the existing ones, in import order
  let nextLevel = floorsOf(st.project).length;
  const queue = items.map((it) => (resolvedKind(it) === 'floor-plan' && it.levelOrder === null ? { ...it, levelOrder: nextLevel++ } : it));
  await Promise.all(
    queue.map(async (it, i) => {
      const id = `rec-${it.id}`;
      const label = `Reading ${it.title || it.triage?.title || it.name}`;
      const cancel = () => {
        signal.cancelled = true;
        api.cancelAi();
      };
      // stagger starts a little so the API isn't hit with everything at once
      await new Promise((r) => setTimeout(r, i * 400));
      useStore.getState().job({ id, label, progress: 0.02, cancel });
      try {
        const d = await recognizeItem(it, useStore.getState().project, (stage, frac) => useStore.getState().job({ id, label, progress: frac, detail: stage, cancel }), signal);
        addDrawing(d);
        added++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!signal.cancelled) useStore.getState().toast(`${it.name}: ${msg}`, 'error');
      } finally {
        useStore.getState().endJob(id);
      }
    })
  );
  const s2 = useStore.getState();
  if (added) {
    s2.toast(`${added} drawing(s) ready${s2.project.settings.automaticMode ? '' : ' — check the Review list'}.`, 'ok');
    const uncertain = s2.project.drawings.some((d) => d.readings.some((r) => !r.accepted && r.confidence < 0.8));
    if (uncertain && !s2.project.settings.automaticMode) s2.set({ dialog: 'readcheck' });
  }
}

function Corners({ item, onChange }: { item: ImportItem; onChange: (q: Quad) => void }) {
  const W = item.imgW ?? 1000,
    H = item.imgH ?? 1000;
  const q: Quad = item.quad ?? { tl: { x: 0, y: 0 }, tr: { x: W, y: 0 }, br: { x: W, y: H }, bl: { x: 0, y: H } };
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<keyof Quad | null>(null);
  const toLocal = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(W, ((e.clientX - r.left) / r.width) * W)), y: Math.max(0, Math.min(H, ((e.clientY - r.top) / r.height) * H)) };
  };
  const hr = Math.max(W, H) * 0.014;
  return (
    <svg
      ref={svg}
      className="corners"
      viewBox={`0 0 ${W} ${H}`}
      onPointerMove={(e) => drag && onChange({ ...q, [drag]: toLocal(e) })}
      onPointerUp={() => setDrag(null)}
      onPointerLeave={() => setDrag(null)}>
      <image href={item.dataUrl} x={0} y={0} width={W} height={H} preserveAspectRatio="none" />
      <path d={`M0 0H${W}V${H}H0Z M${q.tl.x} ${q.tl.y}L${q.bl.x} ${q.bl.y}L${q.br.x} ${q.br.y}L${q.tr.x} ${q.tr.y}Z`} fill="rgba(20,30,50,.45)" fillRule="evenodd" />
      <polygon points={[q.tl, q.tr, q.br, q.bl].map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#2f7cf6" strokeWidth={hr * 0.35} />
      {(Object.keys(q) as (keyof Quad)[]).map((k) => (
        <circle
          key={k}
          cx={q[k].x}
          cy={q[k].y}
          r={hr}
          fill="#fff"
          stroke="#2f7cf6"
          strokeWidth={hr * 0.3}
          style={{ cursor: 'grab' }}
          onPointerDown={(e) => {
            (e.target as Element).setPointerCapture?.(e.pointerId);
            setDrag(k);
          }}
        />
      ))}
    </svg>
  );
}

export function ImportDialog() {
  const project = useStore((s) => s.project);
  const [items, setItems] = useState<ImportItem[]>([]);
  const [cur, setCur] = useState<string | null>(null);
  const [hover, setHover] = useState(false);
  const close = () => useStore.getState().set({ dialog: null });
  const auto = project.settings.automaticMode;
  const patch = (id: string, p: Partial<ImportItem>) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const add = async (files: { name: string; dataUrl: string }[]) => {
    const made = await Promise.all(files.map((f) => newItem(f.name, f.dataUrl)));
    setItems((xs) => [...xs, ...made]);
    if (made[0]) setCur(made[0].id);
    // triage in parallel
    const triaged = await Promise.all(
      made.map(async (it) => {
        patch(it.id, { status: 'triaging' });
        try {
          const t = await triageItem(it, useStore.getState().project);
          setItems((xs) => xs.map((x) => (x.id === it.id ? { ...t, kind: x.kind, title: x.title || t.title, hint: x.hint, levelOrder: x.levelOrder } : x)));
          return t;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          patch(it.id, { status: 'ready', error: msg });
          return { ...it, status: 'ready' as const, error: msg };
        }
      })
    );
    if (auto && triaged.every((t) => !t.error)) {
      close();
      runRecognition(triaged);
    }
  };

  const pick = async () => add(await api.openImages());

  useEffect(() => {
    if (!items.length) pick();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setHover(false);
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
    const read = (f: File) =>
      new Promise<string>((res) => {
        const fr = new FileReader();
        fr.onload = () => res(String(fr.result));
        fr.readAsDataURL(f);
      });
    add(await Promise.all(files.map(async (f) => ({ name: f.name, dataUrl: await read(f) }))));
  };

  const item = items.find((x) => x.id === cur);
  const busy = items.some((x) => x.status === 'triaging');
  const start = () => {
    close();
    runRecognition(items);
  };
  const floors = floorsOf(project);

  return (
    <div className="modal-back" onClick={close}>
      <div
        className={`modal wide import ${hover ? 'drop' : ''}`}
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          setHover(true);
        }}
        onDragLeave={() => setHover(false)}
        onDrop={onDrop}>
        <div className="modal-head">
          <h2>Import sketches</h2>
          <button className="ghost" onClick={close}>
            ✕
          </button>
        </div>
        <div className="import-body">
          <div className="import-list">
            {items.map((it) => (
              <div key={it.id} className={`imp-item ${it.id === cur ? 'active' : ''}`} onClick={() => setCur(it.id)}>
                <img src={it.dataUrl} alt="" />
                <div>
                  <div className="side-name">{it.title || it.name}</div>
                  <div className="small muted">
                    {it.status === 'triaging' ? 'Looking at the photo…' : it.error ? '⚠ set kind manually' : KIND_LABEL[it.kind === 'auto' ? resolvedKind(it) : it.kind].split(' (')[0]}
                  </div>
                </div>
                <button
                  className="ghost small x"
                  onClick={(e) => {
                    e.stopPropagation();
                    setItems((xs) => xs.filter((x) => x.id !== it.id));
                  }}>
                  ×
                </button>
              </div>
            ))}
            <button className="small" onClick={pick}>
              + Add photos
            </button>
            <p className="muted small">…or drop image files here. One photo per floor; enlarged plans, elevations and details can be separate photos.</p>
          </div>
          {item ? (
            <div className="import-detail">
              <div className="import-preview">
                <Corners item={item} onChange={(q) => patch(item.id, { quad: q })} />
                {!!item.rotation && <div className="rot-badge">Will be turned {item.rotation}° clockwise</div>}
              </div>
              <div className="import-form">
                {item.error && <div className="err small">{item.error}</div>}
                {item.triage?.notes && <div className="muted small">AI: {item.triage.notes}</div>}
                <label className="field">
                  <span>What is it?</span>
                  <select value={item.kind} onChange={(e) => patch(item.id, { kind: e.target.value as KindChoice })}>
                    {(Object.keys(KIND_LABEL) as KindChoice[]).map((k) => (
                      <option key={k} value={k}>
                        {k === 'auto' && item.triage ? `Detected: ${KIND_LABEL[resolvedKind({ ...item, kind: 'auto' }) as DrawingKind].split(' (')[0]}` : KIND_LABEL[k]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Title</span>
                  <input value={item.title} placeholder={item.name} onChange={(e) => patch(item.id, { title: e.target.value })} />
                </label>
                {resolvedKind(item) === 'floor-plan' && (
                  <label className="field">
                    <span>Which floor?</span>
                    <select value={item.levelOrder ?? 'auto'} onChange={(e) => patch(item.id, { levelOrder: e.target.value === 'auto' ? null : Number(e.target.value) })}>
                      <option value="auto">Next floor up (level {floors.length + 1})</option>
                      {[0, 1, 2, 3, 4].map((n) => (
                        <option key={n} value={n}>
                          Level {n + 1}
                          {n === 0 ? ' (lowest / basement or first floor)' : ''}
                          {floors.find((f) => f.level?.order === n) ? ` — replaces position of "${floors.find((f) => f.level?.order === n)!.name}"` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="field">
                  <span>Orientation</span>
                  <div className="btnrow">
                    <button className="small" onClick={() => patch(item.id, { rotation: (((item.rotation ?? 0) + 270) % 360) as 0 })}>
                      ⟲ Rotate left
                    </button>
                    <button className="small" onClick={() => patch(item.id, { rotation: (((item.rotation ?? 0) + 90) % 360) as 0 })}>
                      ⟳ Rotate right
                    </button>
                    <button className="small ghost" onClick={() => patch(item.id, { quad: null })}>
                      Use whole photo
                    </button>
                  </div>
                  <small>Drag the blue corners to the edges of the paper. Text should read upright.</small>
                </div>
                <label className="field">
                  <span>Notes for the AI (optional)</span>
                  <textarea rows={3} value={item.hint} placeholder='e.g. "Walls along the top are 2x6. The line through the middle is a beam, not a wall."' onChange={(e) => patch(item.id, { hint: e.target.value })} />
                </label>
              </div>
            </div>
          ) : (
            <div className="import-detail empty">
              <p className="muted">Choose photos of your sketches to begin.</p>
            </div>
          )}
        </div>
        <div className="modal-foot">
          <span className="muted small">
            {project.settings.consistencyRuns > 1 ? 'Each sketch is read twice independently and compared. ' : ''}Model: {project.settings.model}
          </span>
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={!items.length || busy} onClick={start}>
            {busy ? 'Looking at photos…' : `Read ${items.length || ''} sketch${items.length === 1 ? '' : 'es'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
