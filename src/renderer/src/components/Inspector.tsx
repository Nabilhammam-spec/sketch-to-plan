// Properties of the selected item (or of the drawing when nothing is selected).
import { useEffect, useState, type ReactNode } from 'react';
import type { Drawing, DoorStyle, WindowStyle, FixtureKind, CabinetTier, CabinetUnit, StairDir, WallKind } from '@core/types';
import { formatFtIn, parseLength, parseDimText, formatInches } from '@core/units';
import { FIXTURE_LABELS, FIXTURE_SIZES, wallThickness } from '@core/defaults';
import { unitCode } from '@core/rules/cabinets';
import { useStore } from '../store';
import { useSolved, deleteSelection, solvedFor } from '../actions';
import { moveWallLine, moveOpening, setRoomSize, wallMoveAxis } from '@core/edit';
import type { Plan } from '@core/types';
import type { PlanDerived, RoomGeom } from '@core/plan';

/** Run a plan edit against the latest solved geometry; shows the reason and changes nothing if it is refused. */
function applyEdit(drawingId: string, fn: (plan: Plan, pd: PlanDerived) => string | null | void): boolean {
  const st = useStore.getState();
  const d = st.project.drawings.find((x) => x.id === drawingId);
  const pd = solvedFor(st.project).plans.get(drawingId);
  if (!d?.plan || !pd) return false;
  const err = fn(structuredClone(d.plan), pd);
  if (err) {
    st.toast(err, 'error');
    return false;
  }
  st.updateDrawing(drawingId, (x) => void fn(x.plan!, pd));
  return true;
}

function RoomSize({ drawing, room }: { drawing: Drawing; room: RoomGeom }) {
  const [xSide, setXSide] = useState<'min' | 'max'>('max');
  const [ySide, setYSide] = useState<'min' | 'max'>('max');
  const set = (axis: 'x' | 'y', v: number | null) => {
    if (v === null || v < 12) return void useStore.getState().toast('Enter a size of at least 1 ft.', 'error');
    applyEdit(drawing.id, (p, pd) => setRoomSize(p, pd, room, axis, v, axis === 'x' ? xSide : ySide));
  };
  const round = (v: number) => Math.round(v * 16) / 16;
  return (
    <div className="room-size">
      <div className="row2">
        <Field label="Width (clear)">
          <LenInput value={round(room.width)} onChange={(v) => set('x', v)} />
        </Field>
        <Field label="Wall that moves">
          <Select value={xSide} options={[{ v: 'max', l: 'Right' }, { v: 'min', l: 'Left' }]} onChange={setXSide} />
        </Field>
      </div>
      <div className="row2">
        <Field label="Depth (clear)">
          <LenInput value={round(room.depth)} onChange={(v) => set('y', v)} />
        </Field>
        <Field label="Wall that moves">
          <Select value={ySide} options={[{ v: 'max', l: 'Bottom' }, { v: 'min', l: 'Top' }]} onChange={setYSide} />
        </Field>
      </div>
      <p className="muted small">Neighbouring rooms grow or shrink to match, and the written dimensions update.</p>
    </div>
  );
}

function MoveWall({ drawing, wallId }: { drawing: Drawing; wallId: string }) {
  const axis = drawing.plan ? wallMoveAxis(drawing.plan, wallId) : null;
  const [amt, setAmt] = useState<number | null>(12);
  const go = (sign: 1 | -1) => amt && applyEdit(drawing.id, (p, pd) => moveWallLine(p, pd, wallId, sign * amt));
  const [neg, pos] = axis === 'x' ? ['◀ Left', 'Right ▶'] : axis === 'y' ? ['▲ Up', 'Down ▼'] : ['◀ Out', 'In ▶'];
  return (
    <Field label="Move wall by" hint="Or drag the wall. Arrow keys move it 1&quot; (Shift = 1 ft).">
      <div className="move-wall">
        <LenInput value={amt} onChange={setAmt} />
        <button className="small" onClick={() => go(-1)}>
          {neg}
        </button>
        <button className="small" onClick={() => go(1)}>
          {pos}
        </button>
      </div>
    </Field>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function LenInput({ value, onChange, unit = 'ft', allowNull, autoFocus, placeholder }: { value: number | null; onChange: (v: number | null) => void; unit?: 'ft' | 'in'; allowNull?: boolean; autoFocus?: boolean; placeholder?: string }) {
  const fmt = (v: number | null) => (v === null ? (placeholder !== undefined ? '' : '?') : unit === 'in' && v < 48 ? formatInches(v) : formatFtIn(v));
  const [txt, setTxt] = useState(fmt(value));
  const [bad, setBad] = useState(false);
  useEffect(() => setTxt(fmt(value)), [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = () => {
    if (allowNull && (/^\s*\?\s*$/.test(txt) || (placeholder !== undefined && !txt.trim()))) {
      setBad(false);
      if (value !== null) onChange(null);
      return;
    }
    const v = parseLength(txt, unit);
    if (v === null || !isFinite(v)) {
      setBad(true);
      return;
    }
    setBad(false);
    if (v !== value) onChange(v);
    setTxt(fmt(v));
  };
  return <input className={bad ? 'bad' : ''} value={txt} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => setTxt(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

export function TextInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const [txt, setTxt] = useState(value);
  useEffect(() => setTxt(value), [value]);
  return <input value={txt} autoFocus={autoFocus} onChange={(e) => setTxt(e.target.value)} onBlur={() => txt !== value && onChange(txt)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

export function NumInput({ value, onChange, step = 1 }: { value: number; onChange: (v: number) => void; step?: number }) {
  return <input type="number" step={step} value={Number.isFinite(value) ? value : 0} onChange={(e) => onChange(Number(e.target.value))} />;
}

function Select<T extends string>({ value, options, onChange }: { value: T; options: { v: T; l: string }[]; onChange: (v: T) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.v} value={o.v}>
          {o.l}
        </option>
      ))}
    </select>
  );
}

const DOOR_STYLES: DoorStyle[] = ['swing', 'double', 'pocket', 'bifold', 'sliding', 'barn', 'garage', 'cased-opening'];
const WIN_STYLES: WindowStyle[] = ['double-hung', 'single-hung', 'casement', 'slider', 'fixed', 'awning'];

export function Inspector({ drawing }: { drawing: Drawing }) {
  const sel = useStore((s) => s.selection);
  const project = useStore((s) => s.project);
  const solved = useSolved();
  const pd = solved.plans.get(drawing.id);
  const dd = solved.details.get(drawing.id);
  const upd = (fn: (d: Drawing) => void) => useStore.getState().updateDrawing(drawing.id, fn);
  const plan = drawing.plan;
  const title = (t: string, extra?: ReactNode) => (
    <div className="insp-head">
      <h3>{t}</h3>
      {extra}
      {sel && (
        <button className="danger small" onClick={deleteSelection} title="Delete (Del)">
          Delete
        </button>
      )}
    </div>
  );
  const prov = (p?: { source: string; confidence: number }) =>
    p ? <div className="prov">{p.source === 'ai' ? `Read from sketch (${Math.round(p.confidence * 100)}% sure)` : p.source === 'user' ? 'Added by you' : 'Generated'}</div> : null;

  if (!sel) return <DrawingProps drawing={drawing} />;

  if (sel.kind === 'wall' && plan) {
    const w = plan.walls.find((x) => x.id === sel.id);
    const g = pd?.walls.get(sel.id);
    if (!w) return null;
    const upw = (fn: (x: NonNullable<typeof w>) => void) => upd((d) => fn(d.plan!.walls.find((x) => x.id === sel.id)!));
    return (
      <div className="inspector">
        {title('Wall')}
        {prov(w.prov)}
        {g && <div className="kv">Length {formatFtIn(g.length)} (centreline) · {g.exterior ? 'Exterior' : 'Interior'}{pd?.estimatedWalls.has(w.id) ? ' · position estimated' : ''}</div>}
        {g && <MoveWall drawing={drawing} wallId={w.id} />}
        <Field label="Kind">
          <Select<WallKind> value={w.kind} options={[{ v: 'wall', l: 'Full-height wall' }, { v: 'low-wall', l: 'Low / half wall' }, { v: 'separator', l: 'Room separator (no wall)' }]} onChange={(v) => upw((x) => (x.kind = v))} />
        </Field>
        <Field label="Wall type" hint={w.typeLocked ? 'Locked to this type' : 'Chosen automatically from exterior/interior and labels'}>
          <select
            value={g?.type.id ?? w.typeId}
            onChange={(e) =>
              upw((x) => {
                x.typeId = e.target.value;
                x.typeLocked = true;
              })
            }>
            {project.wallTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} — {t.description} ({formatInches(wallThickness(t))})
              </option>
            ))}
          </select>
        </Field>
        {w.typeLocked && (
          <button className="small" onClick={() => upw((x) => (x.typeLocked = false))}>
            Use automatic type
          </button>
        )}
        <Field label="Exterior / interior">
          <Select
            value={w.exteriorLocked ? (w.exterior ? 'ext' : 'int') : 'auto'}
            options={[
              { v: 'auto', l: 'Automatic (outer walls are exterior)' },
              { v: 'ext', l: 'Exterior' },
              { v: 'int', l: 'Interior' },
            ]}
            onChange={(v) =>
              upw((x) => {
                x.exteriorLocked = v !== 'auto';
                x.exterior = v === 'ext';
              })
            }
          />
        </Field>
        <Field label="Height override">
          <LenInput value={w.height ?? null} allowNull placeholder="level ceiling" onChange={(v) => upw((x) => (x.height = v ?? undefined))} />
        </Field>
        <Field label="Note on sketch">
          <TextInput value={w.label ?? ''} onChange={(v) => upw((x) => (x.label = v || undefined))} />
        </Field>
        <button
          className="small"
          onClick={() =>
            upd((d) => {
              // split the wall at its midpoint
              const p = d.plan!;
              const x = p.walls.find((q) => q.id === sel.id)!;
              const a = p.nodes.find((n) => n.id === x.a)!,
                b = p.nodes.find((n) => n.id === x.b)!;
              const id = `n${Date.now().toString(36)}`;
              p.nodes.push({ id, hx: (a.hx + b.hx) / 2, hy: (a.hy + b.hy) / 2, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
              const nw = { ...x, id: `w${Date.now().toString(36)}`, a: id };
              x.b = id;
              p.walls.push(nw);
              for (const o of p.openings) if (o.wallId === x.id && o.t > 0.5) {
                o.wallId = nw.id;
                o.t = (o.t - 0.5) * 2;
              } else if (o.wallId === x.id) o.t = o.t * 2;
            })
          }>
          Split wall in two
        </button>
      </div>
    );
  }

  if (sel.kind === 'node' && plan) {
    return (
      <div className="inspector">
        {title('Wall corner')}
        <p className="muted">Drag to move. Corners fixed by written dimensions don’t move — to move a whole wall, select the wall and drag it instead.</p>
      </div>
    );
  }

  if (sel.kind === 'opening' && plan) {
    const o = plan.openings.find((x) => x.id === sel.id);
    const g = pd?.openings.get(sel.id);
    if (!o) return null;
    const upo = (fn: (x: NonNullable<typeof o>) => void) => upd((d) => fn(d.plan!.openings.find((x) => x.id === sel.id)!));
    const isDoor = o.kind === 'door';
    return (
      <div className="inspector">
        {title(isDoor ? `Door ${o.mark}` : `Window ${o.mark}`)}
        {prov(o.prov)}
        {g && <div className="kv">{g.roomName || '—'}</div>}
        {g && (
          <div className="row2">
            <Field label="Centre from wall end">
              <LenInput value={Math.round(g.offset * 16) / 16} onChange={(v) => v !== null && applyEdit(drawing.id, (p, cur) => void moveOpening(p, cur, o.id, g.wall.id, Math.max(o.width / 2, Math.min(g.wall.length - o.width / 2, v))))} />
            </Field>
            <Field label="Edge from wall end">
              <LenInput value={Math.round((g.offset - o.width / 2) * 16) / 16} onChange={(v) => v !== null && applyEdit(drawing.id, (p, cur) => void moveOpening(p, cur, o.id, g.wall.id, Math.max(o.width / 2, Math.min(g.wall.length - o.width / 2, v + o.width / 2))))} />
            </Field>
          </div>
        )}
        <Field label="Kind">
          <Select
            value={o.kind}
            options={[
              { v: 'door', l: 'Door' },
              { v: 'window', l: 'Window' },
            ]}
            onChange={(v) =>
              upo((x) => {
                x.kind = v;
                x.style = v === 'door' ? 'swing' : 'double-hung';
                x.sill = v === 'door' ? 0 : project.settings.windowHeadHeight - x.height;
              })
            }
          />
        </Field>
        <Field label="Style">
          <Select<string> value={o.style} options={(isDoor ? DOOR_STYLES : WIN_STYLES).map((s) => ({ v: s, l: s.replace('-', ' ') }))} onChange={(v) => upo((x) => (x.style = v as DoorStyle))} />
        </Field>
        <Field label="Mark">
          <TextInput value={o.mark} onChange={(v) => upo((x) => (x.mark = v))} />
        </Field>
        <div className="row2">
          <Field label="Width">
            <LenInput value={o.width} unit="in" onChange={(v) => v && upo((x) => (x.width = v))} />
          </Field>
          <Field label="Height">
            <LenInput value={o.height} unit="in" onChange={(v) => v && upo((x) => (x.height = v))} />
          </Field>
        </div>
        {!isDoor && (
          <Field label="Sill height" hint={`Head at ${formatFtIn(o.sill + o.height)}`}>
            <LenInput value={o.sill} unit="in" onChange={(v) => v !== null && upo((x) => (x.sill = v))} />
          </Field>
        )}
        {isDoor && (
          <div className="btnrow">
            <button className="small" onClick={() => upo((x) => (x.hinge = x.hinge === 'a' ? 'b' : 'a'))}>
              Flip hinge side
            </button>
            <button className="small" onClick={() => upo((x) => (x.swing = x.swing === 1 ? -1 : 1))}>
              Flip swing
            </button>
          </div>
        )}
        <Field label="Size as written">
          <TextInput value={o.sizeText ?? ''} onChange={(v) => upo((x) => (x.sizeText = v || undefined))} />
        </Field>
      </div>
    );
  }

  if (sel.kind === 'dim' && plan) {
    const dm = plan.dimensions.find((x) => x.id === sel.id);
    const g = pd?.dims.get(sel.id);
    if (!dm) return null;
    const upm = (fn: (x: NonNullable<typeof dm>) => void) => upd((d) => fn(d.plan!.dimensions.find((x) => x.id === sel.id)!));
    const reading = drawing.readings.find((r) => r.id === dm.readingId);
    return (
      <div className="inspector">
        {title('Dimension')}
        {prov(dm.prov)}
        {g && (
          <div className={`kv status-${g.status}`}>
            Drawing measures {formatFtIn(g.measured)} · {g.status === 'ok' ? 'controls the plan' : g.status === 'conflict' ? 'conflicts with other dimensions' : g.status === 'unknown' ? 'value unknown — estimated' : g.status === 'excluded' ? 'ignored' : 'not tied to walls'}
          </div>
        )}
        <Field label="Written value" hint={reading ? `Read as "${reading.original}"${reading.alternatives.length ? `, or ${reading.alternatives.join(' / ')}` : ''}` : 'Type 12\'-6", 12 6, 150" or ? for unknown'}>
          <LenInput
            value={dm.value}
            allowNull
            autoFocus={dm.prov.source === 'user'}
            onChange={(v) =>
              upm((x) => {
                x.value = v;
                x.raw = v === null ? '?' : formatFtIn(v);
                x.prov = { source: 'user', confidence: 1 };
              })
            }
          />
        </Field>
        {reading?.alternatives.map((a) => (
          <button
            key={a}
            className="small"
            onClick={() =>
              upm((x) => {
                const p = parseDimText(a);
                if (p.kind === 'length') {
                  x.value = p.value!;
                  x.raw = a;
                }
              })
            }>
            Use {a}
          </button>
        ))}
        <div className="row2">
          <Field label="Measures from">
            <Select value={dm.from.kind === 'wall' ? dm.from.face : 'center'} options={faceOpts(dm.axis)} onChange={(v) => upm((x) => x.from.kind === 'wall' && (x.from.face = v as 'min'))} />
          </Field>
          <Field label="to">
            <Select value={dm.to.kind === 'wall' ? dm.to.face : 'center'} options={faceOpts(dm.axis)} onChange={(v) => upm((x) => x.to.kind === 'wall' && (x.to.face = v as 'min'))} />
          </Field>
        </div>
        <Field label="Priority" hint="When dimensions disagree, the higher priority wins.">
          <NumInput value={dm.priority} onChange={(v) => upm((x) => (x.priority = v))} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={!!dm.excluded} onChange={(e) => upm((x) => (x.excluded = e.target.checked))} /> Ignore this dimension
        </label>
      </div>
    );
  }

  if (sel.kind === 'room' && plan) {
    const r = plan.rooms.find((x) => x.id === sel.id);
    const g = pd?.rooms.find((x) => x.labelIds.includes(sel.id));
    if (!r) return null;
    const upr = (fn: (x: NonNullable<typeof r>) => void) => upd((d) => fn(d.plan!.rooms.find((x) => x.id === sel.id)!));
    return (
      <div className="inspector">
        {title('Room')}
        {prov(r.prov)}
        {g && <div className="kv">{Math.round(g.area / 144)} SF · {formatFtIn(g.width)} × {formatFtIn(g.depth)} clear</div>}
        <Field label="Name">
          <TextInput value={r.name} autoFocus={r.prov.source === 'user'} onChange={(v) => upr((x) => (x.name = v))} />
        </Field>
        {g && pd && <RoomSize drawing={drawing} room={g} />}
        <Field label="Ceiling height" hint="Blank = level default">
          <LenInput value={r.ceilingHeight ?? null} allowNull placeholder="level default" onChange={(v) => upr((x) => (x.ceilingHeight = v ?? undefined))} />
        </Field>
      </div>
    );
  }

  if (sel.kind === 'fixture' && plan) {
    const f = plan.fixtures.find((x) => x.id === sel.id);
    if (!f) return null;
    const upf = (fn: (x: NonNullable<typeof f>) => void) => upd((d) => fn(d.plan!.fixtures.find((x) => x.id === sel.id)!));
    return (
      <div className="inspector">
        {title(FIXTURE_LABELS[f.kind])}
        {prov(f.prov)}
        <Field label="Type">
          <Select<FixtureKind>
            value={f.kind}
            options={(Object.keys(FIXTURE_LABELS) as FixtureKind[]).map((k) => ({ v: k, l: FIXTURE_LABELS[k] }))}
            onChange={(v) =>
              upf((x) => {
                x.kind = v;
                [x.width, x.depth] = FIXTURE_SIZES[v];
              })
            }
          />
        </Field>
        <div className="row2">
          <Field label="Width">
            <LenInput value={f.width} unit="in" onChange={(v) => v && upf((x) => (x.width = v))} />
          </Field>
          <Field label="Depth">
            <LenInput value={f.depth} unit="in" onChange={(v) => v && upf((x) => (x.depth = v))} />
          </Field>
        </div>
        <div className="btnrow">
          <button className="small" onClick={() => upf((x) => (x.rotation = (x.rotation + 90) % 360))}>
            Rotate 90°
          </button>
        </div>
        <Field label="Label">
          <TextInput value={f.label ?? ''} onChange={(v) => upf((x) => (x.label = v || undefined))} />
        </Field>
      </div>
    );
  }

  if (sel.kind === 'cabinet' && plan) {
    const c = plan.cabinetRuns.find((x) => x.id === sel.id);
    const g = pd?.cabinets.get(sel.id);
    if (!c) return null;
    const upc = (fn: (x: NonNullable<typeof c>) => void) => upd((d) => fn(d.plan!.cabinetRuns.find((x) => x.id === sel.id)!));
    return (
      <div className="inspector">
        {title('Cabinet run')}
        {prov(c.prov)}
        {g && <div className="kv">Length {formatFtIn(g.length)}</div>}
        <Field label="Tier">
          <Select<CabinetTier>
            value={c.tier}
            options={(['base', 'upper', 'tall', 'vanity', 'island', 'built-in'] as CabinetTier[]).map((t) => ({ v: t, l: t }))}
            onChange={(v) =>
              upc((x) => {
                x.tier = v;
                x.depth = v === 'upper' ? 12 : v === 'vanity' ? 21 : v === 'built-in' ? x.depth : 24;
              })
            }
          />
        </Field>
        <Field label="Depth">
          <LenInput value={c.depth} unit="in" onChange={(v) => v && upc((x) => (x.depth = v))} />
        </Field>
        <div className="btnrow">
          <button className="small" onClick={() => upc((x) => (x.side = x.side === 1 ? -1 : 1))}>
            Flip front
          </button>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={c.autoLayout}
            onChange={(e) =>
              upc((x) => {
                x.autoLayout = e.target.checked;
                if (!e.target.checked && g) x.units = g.units.map((u) => ({ ...u }));
              })
            }
          />{' '}
          Lay out boxes automatically
        </label>
        <div className="units">
          {(c.autoLayout ? (g?.units ?? []) : c.units).map((u, i) => (
            <UnitRow
              key={i}
              u={u}
              tier={c.tier}
              disabled={c.autoLayout}
              onChange={(nu) => upc((x) => (x.units[i] = nu))}
              onDelete={() => upc((x) => x.units.splice(i, 1))}
            />
          ))}
          {!c.autoLayout && (
            <button className="small" onClick={() => upc((x) => x.units.push({ kind: 'door', width: 18 }))}>
              + Add box
            </button>
          )}
        </div>
      </div>
    );
  }

  if (sel.kind === 'stair' && plan) {
    const s = plan.stairs.find((x) => x.id === sel.id);
    const g = pd?.stairs.get(sel.id);
    if (!s) return null;
    const ups = (fn: (x: NonNullable<typeof s>) => void) => upd((d) => fn(d.plan!.stairs.find((x) => x.id === sel.id)!));
    return (
      <div className="inspector">
        {title('Stair')}
        {prov(s.prov)}
        {g && (
          <div className="kv">
            {g.calc.risers} risers @ {formatInches(g.calc.riserHeight, 16)} · {g.calc.treads} treads @ {formatInches(g.calc.treadDepth)} · run {formatFtIn(g.calc.totalRun)} (room for {formatFtIn(g.calc.available)})
          </div>
        )}
        <Field label="Climbs toward">
          <Select<StairDir> value={s.dir} options={(['up', 'down', 'left', 'right'] as StairDir[]).map((v) => ({ v, l: { up: 'top of page', down: 'bottom of page', left: 'left', right: 'right' }[v] }))} onChange={(v) => ups((x) => (x.dir = v))} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={s.goesDown} onChange={(e) => ups((x) => (x.goesDown = e.target.checked))} /> Goes DOWN from this floor
        </label>
        <Field label="Shape">
          <Select value={s.shape} options={[{ v: 'straight', l: 'Straight' }, { v: 'L', l: 'L with landing' }, { v: 'U', l: 'U with landing' }]} onChange={(v) => ups((x) => (x.shape = v))} />
        </Field>
        <div className="row2">
          <Field label="Tread depth">
            <LenInput value={s.treadDepth} unit="in" onChange={(v) => v && ups((x) => (x.treadDepth = v))} />
          </Field>
          <Field label="Width">
            <LenInput value={s.width ?? null} allowNull placeholder="auto" unit="in" onChange={(v) => ups((x) => (x.width = v ?? undefined))} />
          </Field>
        </div>
        <Field label="Total rise" hint="Blank = floor-to-floor of the level">
          <LenInput value={s.totalRise ?? null} allowNull placeholder="floor-to-floor" onChange={(v) => ups((x) => (x.totalRise = v ?? undefined))} />
        </Field>
      </div>
    );
  }

  if (sel.kind === 'note' && plan) {
    const n = plan.notes.find((x) => x.id === sel.id);
    if (!n) return null;
    return (
      <div className="inspector">
        {title('Note')}
        <Field label="Text">
          <TextInput value={n.text} autoFocus={n.prov.source === 'user'} onChange={(v) => upd((d) => (d.plan!.notes.find((x) => x.id === sel.id)!.text = v))} />
        </Field>
      </div>
    );
  }

  if (sel.kind === 'ddim' && drawing.detail) {
    const dm = drawing.detail.dims.find((x) => x.id === sel.id);
    const g = dd?.dims.get(sel.id);
    if (!dm) return null;
    return (
      <div className="inspector">
        {title('Dimension')}
        {g && <div className={`kv status-${g.status}`}>Drawing measures {formatInches(g.measured)}</div>}
        <Field label="Written value">
          <LenInput
            value={dm.value}
            unit="in"
            allowNull
            onChange={(v) =>
              upd((d) => {
                const x = d.detail!.dims.find((q) => q.id === sel.id)!;
                x.value = v;
                x.raw = v === null ? '?' : formatInches(v);
              })
            }
          />
        </Field>
        <label className="check">
          <input type="checkbox" checked={!!dm.excluded} onChange={(e) => upd((d) => (d.detail!.dims.find((q) => q.id === sel.id)!.excluded = e.target.checked))} /> Ignore this dimension
        </label>
      </div>
    );
  }
  if (sel.kind === 'dlabel' && drawing.detail) {
    const l = drawing.detail.labels.find((x) => x.id === sel.id);
    if (!l) return null;
    return (
      <div className="inspector">
        {title('Label')}
        <Field label="Text">
          <TextInput value={l.text} onChange={(v) => upd((d) => (d.detail!.labels.find((q) => q.id === sel.id)!.text = v))} />
        </Field>
      </div>
    );
  }
  if (sel.kind === 'dprim' && drawing.detail) {
    const pr = drawing.detail.prims.find((x) => x.id === sel.id);
    if (!pr) return null;
    return (
      <div className="inspector">
        {title(`Line work (${pr.type})`)}
        <Field label="Line style">
          <Select value={pr.style} options={['solid', 'heavy', 'thin', 'dashed', 'hidden', 'center'].map((v) => ({ v, l: v }))} onChange={(v) => upd((d) => (d.detail!.prims.find((q) => q.id === sel.id)!.style = v as 'solid'))} />
        </Field>
        <Field label="Fill">
          <Select value={pr.fill ?? 'none'} options={['none', 'stone', 'wood', 'concrete', 'glass', 'solid'].map((v) => ({ v, l: v }))} onChange={(v) => upd((d) => (d.detail!.prims.find((q) => q.id === sel.id)!.fill = v as 'none'))} />
        </Field>
      </div>
    );
  }
  return <DrawingProps drawing={drawing} />;
}

function faceOpts(axis: 'x' | 'y') {
  return axis === 'x'
    ? [
        { v: 'min', l: 'left face' },
        { v: 'center', l: 'centreline' },
        { v: 'max', l: 'right face' },
      ]
    : [
        { v: 'min', l: 'top face' },
        { v: 'center', l: 'centreline' },
        { v: 'max', l: 'bottom face' },
      ];
}

function UnitRow({ u, tier, disabled, onChange, onDelete }: { u: CabinetUnit; tier: string; disabled: boolean; onChange: (u: CabinetUnit) => void; onDelete: () => void }) {
  return (
    <div className="unit-row">
      <select disabled={disabled} value={u.kind} onChange={(e) => onChange({ ...u, kind: e.target.value as CabinetUnit['kind'] })}>
        {['door', 'drawers', 'sink', 'corner', 'filler', 'dishwasher', 'range', 'refrigerator', 'open', 'pantry'].map((k) => (
          <option key={k}>{k}</option>
        ))}
      </select>
      <LenInput value={u.width} unit="in" onChange={(v) => v && !disabled && onChange({ ...u, width: v })} />
      <span className="code">{unitCode(u, tier)}</span>
      {!disabled && (
        <button className="small ghost" onClick={onDelete}>
          ×
        </button>
      )}
    </div>
  );
}

function DrawingProps({ drawing }: { drawing: Drawing }) {
  const upd = (fn: (d: Drawing) => void) => useStore.getState().updateDrawing(drawing.id, fn);
  const solved = useSolved();
  const pd = solved.plans.get(drawing.id);
  const lv = drawing.level;
  return (
    <div className="inspector">
      <div className="insp-head">
        <h3>Drawing</h3>
      </div>
      <Field label="Name">
        <TextInput value={drawing.name} onChange={(v) => upd((d) => (d.name = v))} />
      </Field>
      <Field label="Kind">
        <Select
          value={drawing.kind}
          options={
            drawing.plan
              ? [
                  { v: 'floor-plan', l: 'Floor plan' },
                  { v: 'enlarged-plan', l: 'Enlarged plan' },
                  { v: 'site-plan', l: 'Site plan' },
                ]
              : [
                  { v: 'elevation', l: 'Elevation' },
                  { v: 'detail', l: 'Detail' },
                ]
          }
          onChange={(v) =>
            upd((d) => {
              d.kind = v;
              if (v === 'floor-plan' && !d.level) d.level = { order: 0, ceilingHeight: 96, floorFraming: 11.875 };
            })
          }
        />
      </Field>
      {drawing.kind === 'floor-plan' && lv && (
        <>
          <div className="row2">
            <Field label="Level (0 = lowest)">
              <NumInput value={lv.order} onChange={(v) => upd((d) => (d.level!.order = v))} />
            </Field>
            <Field label="Ceiling height">
              <LenInput value={lv.ceilingHeight} onChange={(v) => v && upd((d) => (d.level!.ceilingHeight = v))} />
            </Field>
          </div>
          <Field label="Floor framing above" hint="Ceiling-to-next-floor depth (joists + subfloor)">
            <LenInput value={lv.floorFraming} unit="in" onChange={(v) => v !== null && upd((d) => (d.level!.floorFraming = v))} />
          </Field>
          <div className="row2">
            <Field label="Align offset X" hint="Shift over the floor below (3D, elevations)">
              <LenInput value={lv.offset?.x ?? 0} onChange={(v) => v !== null && upd((d) => (d.level!.offset = { x: v, y: d.level!.offset?.y ?? 0 }))} />
            </Field>
            <Field label="Align offset Y">
              <LenInput value={lv.offset?.y ?? 0} onChange={(v) => v !== null && upd((d) => (d.level!.offset = { x: d.level!.offset?.x ?? 0, y: v }))} />
            </Field>
          </div>
        </>
      )}
      <Field label="Sheet scale" hint="Automatic picks the largest standard scale that fits">
        <Select
          value={drawing.scaleOverride ? String(drawing.scaleOverride) : 'auto'}
          options={[
            { v: 'auto', l: 'Automatic' },
            ...[3, 1.5, 1, 0.75, 0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625].map((pf) => ({ v: String(pf / 12), l: `${pf}" = 1'-0"` })),
          ]}
          onChange={(v) => upd((d) => (d.scaleOverride = v === 'auto' ? undefined : Number(v)))}
        />
      </Field>
      {pd && (
        <div className="kv">
          {pd.walls.size} walls · {pd.openings.size} openings · {pd.rooms.filter((r) => r.name).length} rooms · {pd.dims.size} dimensions
        </div>
      )}
      <p className="muted small">Select anything on the drawing to edit it. Tools: V select, W wall, D door, N window, M dimension, R room label, T note.</p>
    </div>
  );
}
