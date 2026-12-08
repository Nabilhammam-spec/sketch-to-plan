// Side-by-side check of handwriting the AI was unsure about: the crop from the sketch next to
// the value it produced. Editing a value updates the dimension / room / note it belongs to.
import { useState } from 'react';
import type { Drawing, Reading } from '@core/types';
import { parseDimText, formatFtIn, parseLength, parseOpeningSize } from '@core/units';
import { useStore } from '../store';

/** Apply corrected text to a reading and to the thing it was read for. */
export function applyReading(drawingId: string, readingId: string, text: string) {
  useStore.getState().updateDrawing(drawingId, (d) => {
    const r = d.readings.find((x) => x.id === readingId);
    if (!r) return;
    r.text = text;
    r.accepted = true;
    const t = r.target;
    const pl = d.plan;
    if (t.kind === 'dimension' && pl) {
      const dims = pl.dimensions.filter((x) => x.readingId === r.id || x.id === t.id);
      const p = parseDimText(text);
      for (const dm of dims) {
        if (p.kind === 'pair') dm.value = (dm.axis === 'x' ? p.pair![0] : p.pair![1]) ?? null;
        else if (p.kind === 'length') dm.value = p.value!;
        else if (p.kind === 'unknown') dm.value = null;
        dm.raw = text;
        dm.prov = { source: 'user', confidence: 1 };
      }
    } else if (t.kind === 'ddim' && d.detail) {
      const dm = d.detail.dims.find((x) => x.id === t.id);
      if (dm) {
        const v = /\?/.test(text) ? null : parseLength(text, 'in');
        dm.value = v;
        dm.raw = text;
      }
    } else if (t.kind === 'room' && pl) {
      const rm = pl.rooms.find((x) => x.id === t.id);
      if (rm) rm.name = text;
    } else if (t.kind === 'note' && pl) {
      const n = pl.notes.find((x) => x.id === t.id);
      if (n) n.text = text;
    } else if (t.kind === 'label' && d.detail) {
      const l = d.detail.labels.find((x) => x.id === t.id);
      if (l) l.text = text;
    } else if (t.kind === 'opening' && pl) {
      const o = pl.openings.find((x) => x.id === t.id);
      if (o) {
        o.sizeText = text;
        const sz = parseOpeningSize(text);
        if (sz) {
          o.width = sz.w;
          if (sz.h) o.height = sz.h;
        }
      }
    }
  });
}

function Crop({ d, r }: { d: Drawing; r: Reading }) {
  if (!d.sketch) return null;
  const padX = r.bbox.w * 0.6,
    padY = r.bbox.h * 0.6;
  const bx = r.bbox.x - padX,
    by = r.bbox.y - padY,
    bw = r.bbox.w + padX * 2,
    bh = r.bbox.h + padY * 2;
  const W = 260,
    H = 110;
  const s = Math.min(W / bw, H / bh, 4);
  return (
    <div className="crop" style={{ width: W, height: H }}>
      <div
        style={{
          width: bw * s,
          height: bh * s,
          backgroundImage: `url(${d.sketch.dataUrl})`,
          backgroundSize: `${d.sketch.width * s}px ${d.sketch.height * s}px`,
          backgroundPosition: `${-bx * s}px ${-by * s}px`,
        }}
      />
    </div>
  );
}

function Row({ d, r }: { d: Drawing; r: Reading }) {
  const [txt, setTxt] = useState(r.text);
  const parsed = r.target.kind === 'dimension' ? parseDimText(txt) : null;
  const preview =
    parsed?.kind === 'length' ? formatFtIn(parsed.value!) : parsed?.kind === 'pair' ? parsed.pair!.map((v) => (v === null ? '?' : formatFtIn(v))).join(' × ') : parsed?.kind === 'unknown' ? 'unknown (will be estimated)' : parsed ? '⚠ not a length' : '';
  return (
    <div className={`rc-row ${r.accepted ? 'accepted' : ''}`}>
      <Crop d={d} r={r} />
      <div className="rc-edit">
        <div className="muted small">
          {r.target.kind} · {Math.round(r.confidence * 100)}% sure{r.original !== r.text ? ` · first read "${r.original}"` : ''}
        </div>
        <input value={txt} onChange={(e) => setTxt(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && applyReading(d.id, r.id, txt)} />
        {preview && <div className="small">{preview}</div>}
        <div className="btnrow">
          {r.alternatives.map((a) => (
            <button key={a} className="small" onClick={() => setTxt(a)}>
              {a}
            </button>
          ))}
          <button className="small primary" onClick={() => applyReading(d.id, r.id, txt)}>
            {r.accepted ? 'Accepted ✓' : 'Accept'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ReadCheck() {
  const project = useStore((s) => s.project);
  const [all, setAll] = useState(false);
  const rows = project.drawings.flatMap((d) => d.readings.filter((r) => all || r.confidence < 0.8).map((r) => ({ d, r })));
  const close = () => useStore.getState().set({ dialog: null });
  return (
    <div className="modal-back" onClick={close}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Read check</h2>
          <label className="check small">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> show every reading, not just uncertain ones
          </label>
          <button className="ghost" onClick={close}>
            ✕
          </button>
        </div>
        <p className="muted">Each crop is the handwriting as it appears on your sketch. Fix anything misread; accepted values drive the drawing.</p>
        <div className="rc-list">
          {!rows.length && <p className="muted pad">Nothing uncertain — every handwritten value was read the same way twice.</p>}
          {rows.map(({ d, r }) => (
            <div key={r.id}>
              <Row d={d} r={r} />
            </div>
          ))}
        </div>
        <div className="modal-foot">
          <button className="primary" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
