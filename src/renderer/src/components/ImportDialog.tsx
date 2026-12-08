// Import sketch photos: pick files, let the AI triage each one (kind, rotation, paper corners),
// adjust anything, then read them. Reading runs in the background with progress in the top bar.
import { useEffect, useRef, useState } from 'react';
import type { DrawingKind } from '@core/types';
import { floorsOf } from '@core/project';
import { useStore } from '../store';
import { api } from '../api';
import { addDrawing } from '../actions';
import { triageItem, recognizeItem, resolvedKind, type ImportItem, type KindChoice } from '../pipeline';
import { normalizePhoto, type Quad } from '../imageprep';
import { AiFailure, BLOCKING, KEYS_URL, BILLING_URL, openAiSettings, reportUnexpected, showAiFailure } from '../errors';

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
  const ph = await normalizePhoto(dataUrl);
  const s = Math.min(1, THUMB / Math.max(ph.width, ph.height));
  return { id: `imp${++nid}`, name, dataUrl: ph.dataUrl, kind: 'auto', title: '', hint: '', levelOrder: null, status: 'new', imgW: Math.round(ph.width * s), imgH: Math.round(ph.height * s), quad: null, rotation: 0 };
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Read the given items in the background, adding each drawing as it finishes. Never throws. */
export async function runRecognition(items: ImportItem[]) {
  const st = useStore.getState();
  const signal = { cancelled: false };
  let added = 0;
  let blocking: AiFailure | null = null;
  const failed: { item: ImportItem; message: string }[] = [];
  // floors without an explicit level go above the existing ones, in import order
  let nextLevel = floorsOf(st.project).length;
  const queue = items.map((it) => (resolvedKind(it) === 'floor-plan' && it.levelOrder === null ? { ...it, levelOrder: nextLevel++ } : it));
  const cancel = () => {
    signal.cancelled = true;
    api.cancelAi();
  };
  await Promise.all(
    queue.map(async (it, i) => {
      const id = `rec-${it.id}`;
      const label = `Reading ${it.title || it.triage?.title || it.name}`;
      // stagger starts a little so the API isn't hit with everything at once
      await new Promise((r) => setTimeout(r, i * 400));
      if (signal.cancelled) return;
      useStore.getState().job({ id, label, progress: 0.02, cancel });
      try {
        const d = await recognizeItem(it, useStore.getState().project, (stage, frac) => useStore.getState().job({ id, label, progress: frac, detail: stage, cancel }), signal);
        if (!signal.cancelled) {
          addDrawing(d);
          added++;
        }
      } catch (e) {
        const kind = e instanceof AiFailure ? e.kind : 'other';
        if (kind === 'cancelled' || signal.cancelled) return;
        if (BLOCKING.has(kind)) {
          // the same problem will hit every other sketch: stop them and ask once
          if (!blocking) blocking = e as AiFailure;
          cancel();
          return;
        }
        if (!(e instanceof AiFailure)) reportUnexpected('recognize', e);
        failed.push({ item: it, message: errMsg(e) });
      } finally {
        useStore.getState().endJob(id);
      }
    })
  );
  const s2 = useStore.getState();
  if (blocking) {
    const b = blocking as AiFailure;
    showAiFailure(b.kind, b.message);
    return;
  }
  if (failed.length) {
    const names = failed.map((f) => `• ${f.item.title || f.item.name}: ${f.message}`).join('\n');
    s2.set({
      alert: {
        title: failed.length === 1 ? 'One sketch could not be read' : `${failed.length} sketches could not be read`,
        message: `${added ? `${added} sketch(es) were read successfully. ` : ''}These were not:`,
        detail: names,
        actions: [{ label: 'Try again', primary: true, run: () => (s2.set({ alert: null }), runRecognition(failed.map((f) => f.item))) }, { label: 'Close' }],
      },
    });
  }
  if (added) {
    s2.toast(`${added} drawing(s) ready${s2.project.settings.automaticMode ? '' : ' — check the Review list'}.`, 'ok');
    const uncertain = s2.project.drawings.some((d) => d.readings.some((r) => !r.accepted && r.confidence < 0.8));
    if (uncertain && !s2.project.settings.automaticMode && !failed.length) s2.set({ dialog: 'readcheck' });
  }
}

type Conn = { state: 'checking' } | { state: 'ok' } | { state: 'failed'; kind: string; message: string };

/** Shown inside the import dialog until Claude is reachable with a working key. */
function ConnectPanel({ conn, onRetry }: { conn: Conn; onRetry: () => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (conn.state !== 'failed') return null;
  const needsKey = conn.kind === 'nokey' || conn.kind === 'auth';
  const save = async () => {
    setBusy(true);
    setErr(null);
    const r = await api.setKey(key);
    if (!r.ok) {
      setErr(r.error);
      setBusy(false);
      return;
    }
    setKey('');
    setBusy(false);
    onRetry();
  };
  return (
    <div className="connect">
      <div className="connect-text">
        <b>{conn.kind === 'nokey' ? 'Connect to Claude to read sketches' : conn.kind === 'auth' ? 'Your API key was not accepted' : conn.kind === 'billing' ? 'Your Anthropic account is out of credits' : conn.kind === 'network' ? 'Cannot reach Claude' : 'Claude is not available right now'}</b>
        <p className="small">
          {conn.kind === 'nokey'
            ? 'Sketch to Plan uses Claude to read your drawings. Paste your Anthropic API key below — it is stored encrypted on this computer and is only sent to Anthropic.'
            : conn.message}
        </p>
      </div>
      {needsKey && (
        <div className="btnrow">
          <input type="password" className="key-input" value={key} placeholder="sk-ant-…" autoFocus onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && key.trim() && save()} />
          <button className="primary small" disabled={!key.trim() || busy} onClick={save}>
            {busy ? 'Checking…' : 'Save and connect'}
          </button>
          <button className="small ghost" onClick={() => api.openExternal(KEYS_URL)}>
            Get a key ↗
          </button>
        </div>
      )}
      {conn.kind === 'billing' && (
        <div className="btnrow">
          <button className="primary small" onClick={() => api.openExternal(BILLING_URL)}>
            Add credits ↗
          </button>
          <button className="small" onClick={onRetry}>
            I've added credits — check again
          </button>
        </div>
      )}
      {!needsKey && conn.kind !== 'billing' && (
        <div className="btnrow">
          <button className="small primary" onClick={onRetry}>
            Try again
          </button>
          {conn.kind === 'model' && (
            <button className="small" onClick={openAiSettings}>
              Open Settings
            </button>
          )}
        </div>
      )}
      {err && <div className="err small">{err}</div>}
    </div>
  );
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
  const [rejected, setRejected] = useState<{ name: string; message: string }[]>([]);
  const [cur, setCur] = useState<string | null>(null);
  const [hover, setHover] = useState(false);
  const [loading, setLoading] = useState(0);
  const [conn, setConn] = useState<Conn>({ state: 'checking' });
  const connRef = useRef<Conn>(conn);
  connRef.current = conn;
  const itemsRef = useRef<ImportItem[]>(items);
  itemsRef.current = items;
  const close = () => useStore.getState().set({ dialog: null });
  const auto = project.settings.automaticMode;
  const patch = (id: string, p: Partial<ImportItem>) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));

  /** Ask the AI what each photo is. Skipped (manual choices still work) when not connected. */
  const triageAll = async (list: ImportItem[]): Promise<ImportItem[]> => {
    if (connRef.current.state !== 'ok') return list;
    return Promise.all(
      list.map(async (it) => {
        patch(it.id, { status: 'triaging', error: undefined });
        try {
          const t = await triageItem(it, useStore.getState().project);
          setItems((xs) => xs.map((x) => (x.id === it.id ? { ...t, kind: x.kind, title: x.title || t.title, hint: x.hint, levelOrder: x.levelOrder } : x)));
          return t;
        } catch (e) {
          const kind = e instanceof AiFailure ? e.kind : 'other';
          if (BLOCKING.has(kind) || kind === 'network') setConn({ state: 'failed', kind, message: errMsg(e) });
          const msg = BLOCKING.has(kind) ? undefined : `Could not detect the drawing type automatically (${errMsg(e)}). Choose it below.`;
          patch(it.id, { status: 'ready', error: msg });
          return { ...it, status: 'ready' as const, error: msg ?? 'not connected' };
        }
      })
    );
  };

  const check = async () => {
    setConn({ state: 'checking' });
    const r = await api.testKey(useStore.getState().project.settings.model);
    const next: Conn = r.ok ? { state: 'ok' } : { state: 'failed', kind: r.kind, message: r.error };
    setConn(next);
    connRef.current = next;
    // photos added before the connection worked can now be looked at
    if (next.state === 'ok') triageAll(itemsRef.current.filter((x) => !x.triage && x.status !== 'triaging'));
    return next;
  };

  const add = async (files: { name: string; dataUrl: string }[], errors: { name: string; message: string }[] = []) => {
    setRejected((r) => [...r, ...errors]);
    if (!files.length) return;
    setLoading((n) => n + files.length);
    const made: ImportItem[] = [];
    for (const f of files) {
      try {
        made.push(await newItem(f.name, f.dataUrl));
      } catch (e) {
        setRejected((r) => [...r, { name: f.name, message: errMsg(e) }]);
      } finally {
        setLoading((n) => n - 1);
      }
    }
    if (!made.length) return;
    setItems((xs) => [...xs, ...made]);
    setCur(made[0].id);
    const triaged = await triageAll(made);
    if (auto && connRef.current.state === 'ok' && triaged.every((t) => !t.error)) {
      close();
      runRecognition(triaged);
    }
  };

  const pick = async () => {
    try {
      const r = await api.openImages();
      await add(r.files, r.errors);
    } catch (e) {
      reportUnexpected('import pick', e);
    }
  };

  useEffect(() => {
    check().then((c) => {
      // open the file picker straight away only when everything is ready
      if (c.state === 'ok' && !itemsRef.current.length) pick();
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setHover(false);
    const all = [...e.dataTransfer.files];
    const files: { name: string; dataUrl: string }[] = [];
    const errors: { name: string; message: string }[] = [];
    for (const f of all) {
      try {
        if (/\.(heic|heif)$/i.test(f.name) || /heic|heif/i.test(f.type)) {
          const r = await api.convertImage(f.name, new Uint8Array(await f.arrayBuffer()));
          if (!r.ok) throw new Error(r.error);
          files.push({ name: f.name, dataUrl: r.value });
        } else if (f.type.startsWith('image/')) {
          files.push({
            name: f.name,
            dataUrl: await new Promise<string>((res, rej) => {
              const fr = new FileReader();
              fr.onload = () => res(String(fr.result));
              fr.onerror = () => rej(new Error('The file could not be read.'));
              fr.readAsDataURL(f);
            }),
          });
        } else errors.push({ name: f.name, message: 'Not a photo. Use JPEG, PNG or HEIC images of your sketches.' });
      } catch (err) {
        errors.push({ name: f.name, message: errMsg(err) });
      }
    }
    add(files, errors);
  };

  const item = items.find((x) => x.id === cur);
  const busy = items.some((x) => x.status === 'triaging') || loading > 0;
  const connected = conn.state === 'ok';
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
        {conn.state === 'checking' && <div className="muted small pad0">Checking the connection to Claude…</div>}
        <ConnectPanel conn={conn} onRetry={check} />
        {rejected.length > 0 && (
          <div className="rejected">
            {rejected.map((r, i) => (
              <div key={i} className="small">
                ⚠ <b>{r.name || 'Photos'}</b> could not be added: {r.message}
              </div>
            ))}
            <button className="ghost small" onClick={() => setRejected([])}>
              Dismiss
            </button>
          </div>
        )}
        <div className="import-body">
          <div className="import-list">
            {items.map((it) => (
              <div key={it.id} className={`imp-item ${it.id === cur ? 'active' : ''}`} onClick={() => setCur(it.id)}>
                <img src={it.dataUrl} alt="" />
                <div>
                  <div className="side-name">{it.title || it.name}</div>
                  <div className="small muted">
                    {it.status === 'triaging' ? 'Looking at the photo…' : it.kind === 'auto' && !it.triage ? (it.error ? '⚠ choose what it is' : 'Type detected when connected') : KIND_LABEL[it.kind === 'auto' ? resolvedKind(it) : it.kind].split(' (')[0]}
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
              <div className="dropzone">
                <p>{loading > 0 ? 'Opening photos…' : 'Drop photos of your sketches here'}</p>
                <button className="primary" onClick={pick}>
                  Choose photos…
                </button>
                <p className="muted small">JPEG, PNG or iPhone HEIC. One floor per photo; elevations and details can be separate photos.</p>
              </div>
            </div>
          )}
        </div>
        <div className="modal-foot">
          <span className="muted small">
            {project.settings.consistencyRuns > 1 ? 'Each sketch is read twice independently and compared. ' : ''}Model: {project.settings.model}
          </span>
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={!items.length || busy || !connected} onClick={start} title={!connected ? 'Add your API key above first' : undefined}>
            {loading > 0 ? 'Opening photos…' : busy ? 'Looking at photos…' : !connected ? 'Connect to Claude first' : `Read ${items.length || ''} sketch${items.length === 1 ? '' : 'es'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
