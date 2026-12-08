// Interactive review canvas for plans and details: the clean drawing over the original sketch,
// with selection, dragging and simple drawing tools. Model units are inches.
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPE, type ReactNode } from 'react';
import type { Drawing, Pt, Plan, Wall, Opening } from '@core/types';
import type { PlanDerived } from '@core/plan';
import type { DetailDerived } from '@core/detail';
import { SvgPainter } from '@core/render/painter';
import { renderPlan, EDITOR_OPTS } from '@core/render/plan';
import { renderDetail } from '@core/render/detail';
import { primGeom } from '@core/detail';
import { projectT, dist, uid, lerp, distToSegment } from '@core/geometry';
import { defaultExteriorTypeId } from '@core/defaults';
import { useStore, type Selection } from '../store';
import { useSolved, selectById } from '../actions';

// editor line weights as if plotted at 1/4" = 1'-0" (plans) or 1" = 1'-0" (details)
const paperFor = (isPlan: boolean) => (isPlan ? 48 : 12);

interface ViewState {
  x: number; // model coordinate at the left edge
  y: number;
  s: number; // screen px per inch
}

export function PlanCanvas({ drawing }: { drawing: Drawing }) {
  const solved = useSolved();
  const pd = solved.plans.get(drawing.id);
  const dd = solved.details.get(drawing.id);
  const ref = useRef<HTMLDivElement>(null);
  const [vs, setVs] = useState<ViewState>({ x: -100, y: -100, s: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const zoomFitTick = useStore((s) => s.zoomFitTick);
  const focus = useStore((s) => s.focus);
  const showSketch = useStore((s) => s.showSketch);
  const opacity = useStore((s) => s.sketchOpacity);
  const tool = useStore((s) => s.tool);
  const selection = useStore((s) => s.selection);
  const project = useStore((s) => s.project);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [wallStart, setWallStart] = useState<Pt | null>(null);
  const [dimFirst, setDimFirst] = useState<string | null>(null);
  const drag = useRef<null | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number } | { kind: 'move'; sel: Selection; start: Pt; moved: boolean }>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const bounds = useMemo(() => {
    if (pd) return pd.bounds;
    if (dd) return dd.bounds;
    return { minX: 0, minY: 0, maxX: 240, maxY: 240, w: 240, h: 240 };
  }, [pd, dd]);

  // zoom to fit on drawing change / request
  useEffect(() => {
    if (!size.w || !size.h) return;
    const m = 60;
    const s = Math.min((size.w - 2 * m) / Math.max(bounds.w, 24), (size.h - 2 * m) / Math.max(bounds.h, 24));
    setVs({ s, x: bounds.minX - (size.w / s - bounds.w) / 2, y: bounds.minY - (size.h / s - bounds.h) / 2 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomFitTick, drawing.id, size.w > 0 && size.h > 0 ? 1 : 0]);

  const mountedAt = useRef(Date.now());
  useEffect(() => {
    if (!focus || focus.tick < mountedAt.current || !size.w) return;
    setVs((v) => {
      const s = Math.max(v.s, 2);
      return { s, x: focus.x - size.w / 2 / s, y: focus.y - size.h / 2 / s };
    });
  }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps

  // static drawing (re-rendered on every project change)
  const svg = useMemo(() => {
    const p = new SvgPainter(1, 1);
    const PAPER = paperFor(!!pd);
    p.push(0, 0, 1 / PAPER);
    try {
      if (pd) renderPlan(p, project, drawing, pd, EDITOR_OPTS);
      else if (dd) renderDetail(p, drawing, dd, 'editor');
    } catch (e) {
      console.error(e);
    }
    p.pop();
    return p.defs() + `<g transform="scale(${PAPER})">${p.body()}</g>`;
  }, [pd, dd, project, drawing]);

  const toModel = (e: { clientX: number; clientY: number }): Pt => {
    const r = ref.current!.getBoundingClientRect();
    return { x: vs.x + (e.clientX - r.left) / vs.s, y: vs.y + (e.clientY - r.top) / vs.s };
  };

  const onWheel = (e: React.WheelEvent) => {
    const m = toModel(e);
    const f = Math.exp(-e.deltaY * 0.0015);
    const s = Math.min(60, Math.max(0.05, vs.s * f));
    setVs({ s, x: m.x - (m.x - vs.x) * (vs.s / s), y: m.y - (m.y - vs.y) * (vs.s / s) });
  };

  const st = useStore.getState;
  const upd = (fn: (d: Drawing) => void, coalesce?: string) => st().updateDrawing(drawing.id, fn, coalesce ? { coalesce } : undefined);

  // ---------------------------------------------------------------- tools
  const snapNode = (p: Pt): { id?: string; p: Pt } => {
    if (!pd) return { p };
    let best: { id: string; d: number; p: Pt } | null = null;
    for (const [id, q] of pd.nodes) {
      const d = dist(p, q);
      if (d < 14 / vs.s + 3 && (!best || d < best.d)) best = { id, d, p: q };
    }
    return best ? { id: best.id, p: best.p } : { p };
  };
  const wallAt = (p: Pt) => {
    if (!pd) return null;
    let best: { id: string; d: number } | null = null;
    for (const wg of pd.walls.values()) {
      const d = distToSegment(p, wg.a, wg.b);
      if (d < wg.thickness / 2 + 8 / vs.s && (!best || d < best.d)) best = { id: wg.id, d };
    }
    return best?.id ?? null;
  };

  const addWall = (a: Pt, b: Pt) => {
    if (!pd) return;
    const sa = snapNode(a),
      sb = snapNode(b);
    const inv = (q: Pt) => pd.map.inv(q);
    upd((d) => {
      const plan = d.plan!;
      const mk = (s: { id?: string; p: Pt }) => {
        if (s.id) return s.id;
        const h = inv(s.p);
        const id = uid('n');
        plan.nodes.push({ id, hx: h.x, hy: h.y, x: s.p.x, y: s.p.y });
        return id;
      };
      const ia = mk(sa),
        ib = mk(sb);
      if (ia === ib) return;
      const w: Wall = { id: uid('w'), a: ia, b: ib, kind: 'wall', typeId: 'INT-4', exterior: false, prov: { source: 'user', confidence: 1 } };
      plan.walls.push(w);
    });
  };

  const addOpening = (p: Pt, kind: 'door' | 'window') => {
    const wid = wallAt(p);
    if (!wid || !pd) return;
    const wg = pd.walls.get(wid)!;
    const t = Math.max(0.05, Math.min(0.95, projectT(p, wg.a, wg.b)));
    const id = uid('o');
    upd((d) => {
      const plan = d.plan!;
      const doors = plan.openings.filter((o) => o.kind === 'door').map((o) => parseInt(o.mark) || 0);
      const wins = plan.openings.filter((o) => o.kind === 'window');
      const o: Opening = {
        id,
        wallId: wid,
        kind,
        style: kind === 'door' ? 'swing' : 'double-hung',
        t,
        width: kind === 'door' ? (wg.exterior ? 36 : 32) : 36,
        height: kind === 'door' ? project.settings.doorHeight : 48,
        sill: kind === 'door' ? 0 : project.settings.windowHeadHeight - 48,
        hinge: 'a',
        swing: 1,
        mark: kind === 'door' ? String(Math.max(((d.level?.order ?? 0) + 1) * 100, ...doors) + 1) : String.fromCharCode(65 + (wins.length % 26)),
        prov: { source: 'user', confidence: 1 },
      };
      plan.openings.push(o);
    });
    st().select({ kind: 'opening', id });
  };

  const addDimBetween = (w1: string, w2: string) => {
    if (!pd) return;
    const a = pd.walls.get(w1)!,
      b = pd.walls.get(w2)!;
    if (a.orient !== b.orient || a.orient === 'a') {
      st().toast('Pick two parallel walls (both horizontal or both vertical).', 'error');
      return;
    }
    const axis: 'x' | 'y' = a.orient === 'v' ? 'x' : 'y';
    const pa = axis === 'x' ? a.a.x : a.a.y,
      pb = axis === 'x' ? b.a.x : b.a.y;
    const [lo, hi] = pa <= pb ? [a, b] : [b, a];
    const gap = Math.abs(pb - pa) - lo.thickness / 2 - hi.thickness / 2;
    const id = uid('d');
    const mid = lerp(lerp(lo.a, lo.b, 0.5), lerp(hi.a, hi.b, 0.5), 0.5);
    upd((d) => {
      d.plan!.dimensions.push({
        id,
        axis,
        from: { kind: 'wall', id: lo.id, face: 'max' },
        to: { kind: 'wall', id: hi.id, face: 'min' },
        value: Math.round(gap),
        raw: undefined,
        kind: 'other',
        perpHint: axis === 'x' ? pd.map.inv(mid).y : pd.map.inv(mid).x,
        priority: 25,
        prov: { source: 'user', confidence: 1 },
      });
    });
    st().select({ kind: 'dim', id });
    st().toast('Dimension added — type its value in the inspector.', 'info');
  };

  const onBgDown = (e: RPE) => {
    const p = toModel(e);
    if (e.button === 1 || e.button === 2 || (tool === 'select' && e.button === 0)) {
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: vs.x, vy: vs.y };
      (e.target as Element).setPointerCapture?.(e.pointerId);
      if (tool === 'select' && e.button === 0) st().select(null);
      return;
    }
    if (!pd) return;
    if (tool === 'wall') {
      const sp = snapNode(p).p;
      if (!wallStart) setWallStart(sp);
      else {
        let q = snapNode(p).p;
        if (!e.altKey && !snapNode(p).id) q = Math.abs(q.x - wallStart.x) > Math.abs(q.y - wallStart.y) ? { x: q.x, y: wallStart.y } : { x: wallStart.x, y: q.y };
        addWall(wallStart, q);
        setWallStart(q);
      }
    } else if (tool === 'door' || tool === 'window') addOpening(p, tool);
    else if (tool === 'dim') {
      const w = wallAt(p);
      if (!w) return;
      if (!dimFirst) setDimFirst(w);
      else {
        addDimBetween(dimFirst, w);
        setDimFirst(null);
      }
    } else if (tool === 'room' || tool === 'note') {
      const h = pd.map.inv(p);
      const id = uid(tool === 'room' ? 'r' : 't');
      upd((d) => {
        if (tool === 'room') d.plan!.rooms.push({ id, name: 'Room', hx: h.x, hy: h.y, prov: { source: 'user', confidence: 1 } });
        else d.plan!.notes.push({ id, text: 'Note', hx: h.x, hy: h.y, prov: { source: 'user', confidence: 1 } });
      });
      st().select({ kind: tool === 'room' ? 'room' : 'note', id });
      st().setTool('select');
    }
  };

  const onMove = (e: RPE) => {
    const p = toModel(e);
    setCursor(p);
    const dg = drag.current;
    if (!dg) return;
    if (dg.kind === 'pan') {
      setVs((v) => ({ ...v, x: dg.vx - (e.clientX - dg.sx) / v.s, y: dg.vy - (e.clientY - dg.sy) / v.s }));
      return;
    }
    if (dist(p, dg.start) * vs.s < 3 && !dg.moved) return;
    dg.moved = true;
    moveSelection(dg.sel, p, e.shiftKey);
  };

  const moveSelection = (sel: Selection, p: Pt, free: boolean) => {
    if (pd) {
      const h = pd.map.inv(p);
      const key = `drag:${sel.id}`;
      if (sel.kind === 'node')
        upd((d) => {
          const n = d.plan!.nodes.find((x) => x.id === sel.id);
          if (n) {
            n.hx = h.x;
            n.hy = h.y;
          }
        }, key);
      else if (sel.kind === 'opening') {
        const og = pd.openings.get(sel.id);
        if (!og) return;
        const t = Math.max(0.02, Math.min(0.98, projectT(p, og.wall.a, og.wall.b)));
        upd((d) => {
          const o = d.plan!.openings.find((x) => x.id === sel.id);
          if (o) {
            o.t = t;
            o.offset = undefined;
          }
        }, key);
      } else if (sel.kind === 'fixture' || sel.kind === 'room' || sel.kind === 'note')
        upd((d) => {
          const arr = sel.kind === 'fixture' ? d.plan!.fixtures : sel.kind === 'room' ? d.plan!.rooms : d.plan!.notes;
          const o = (arr as { id: string; hx: number; hy: number }[]).find((x) => x.id === sel.id);
          if (o) {
            o.hx = h.x;
            o.hy = h.y;
          }
        }, key);
      else if (sel.kind === 'stair') {
        const sg = pd.stairs.get(sel.id);
        if (!sg) return;
        upd((d) => {
          const s = d.plan!.stairs.find((x) => x.id === sel.id);
          if (!s) return;
          const w = s.hx2 - s.hx1,
            hh = s.hy2 - s.hy1;
          s.hx1 = h.x - w / 2;
          s.hy1 = h.y - hh / 2;
          s.hx2 = h.x + w / 2;
          s.hy2 = h.y + hh / 2;
        }, key);
      } else if (sel.kind === 'dim') {
        const dg2 = pd.dims.get(sel.id);
        if (!dg2) return;
        upd((d) => {
          const o = d.plan!.dimensions.find((x) => x.id === sel.id);
          if (o) o.perpHint = o.axis === 'x' ? h.y : h.x;
        }, key);
      }
    }
    void free;
  };

  const onUp = () => {
    drag.current = null;
  };

  const startMove = (sel: Selection) => (e: RPE) => {
    if (tool !== 'select' || e.button !== 0) return;
    e.stopPropagation();
    st().select(sel);
    drag.current = { kind: 'move', sel, start: toModel(e), moved: false };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };

  // keyboard: escape cancels tools
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWallStart(null);
        setDimFirst(null);
        if (useStore.getState().tool !== 'select') useStore.getState().setTool('select');
        else useStore.getState().select(null);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  useEffect(() => {
    setWallStart(null);
    setDimFirst(null);
  }, [tool]);

  const sw = (px: number) => px / vs.s; // screen px -> model
  const sk = drawing.sketch;
  const flags = pd?.flags ?? dd?.flags ?? [];

  return (
    <div ref={ref} className={`canvas tool-${tool}`} onWheel={onWheel} onContextMenu={(e) => e.preventDefault()}>
      <svg width={size.w} height={size.h} onPointerDown={onBgDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => setCursor(null)}>
        <rect x={0} y={0} width={size.w} height={size.h} fill="#fbfbf9" />
        <g transform={`scale(${vs.s}) translate(${-vs.x} ${-vs.y})`}>
          {showSketch && sk?.dataUrl && (
            <image href={sk.dataUrl} x={0} y={0} width={sk.width / sk.pxPerInch} height={sk.height / sk.pxPerInch} opacity={opacity} preserveAspectRatio="none" style={{ pointerEvents: 'none' }} />
          )}
          <g dangerouslySetInnerHTML={{ __html: svg }} style={{ pointerEvents: 'none' }} />
          {pd && <PlanHits pd={pd} plan={drawing.plan!} sel={selection} sw={sw} startMove={startMove} tool={tool} dimFirst={dimFirst} onPick={(s) => st().select(s)} />}
          {dd && <DetailHits dd={dd} drawing={drawing} sel={selection} sw={sw} onPick={(s) => st().select(s)} />}
          {tool === 'wall' && wallStart && cursor && <line x1={wallStart.x} y1={wallStart.y} x2={Math.abs(cursor.x - wallStart.x) > Math.abs(cursor.y - wallStart.y) ? cursor.x : wallStart.x} y2={Math.abs(cursor.x - wallStart.x) > Math.abs(cursor.y - wallStart.y) ? wallStart.y : cursor.y} stroke="#1857b8" strokeWidth={sw(2)} strokeDasharray={`${sw(6)} ${sw(4)}`} />}
          {flags.map((f, i) =>
            f.at ? (
              <g key={f.key} transform={`translate(${f.at.x} ${f.at.y})`} className="flag-pin" onPointerDown={(e) => { e.stopPropagation(); if (f.refs[0]) selectById(drawing.id, f.refs[0]); }}>
                <circle r={sw(9)} fill={f.severity === 'error' ? '#d22' : f.severity === 'warning' ? '#e08a00' : '#3a7bd5'} stroke="#fff" strokeWidth={sw(1.5)} />
                <text fontSize={sw(10)} textAnchor="middle" dy={sw(3.5)} fill="#fff" fontWeight="bold">{f.severity === 'info' ? 'i' : '!'}</text>
                <title>{f.message}</title>
              </g>
            ) : (
              <g key={f.key + i} />
            )
          )}
        </g>
      </svg>
      <div className="canvas-hud">
        {tool === 'wall' && <span>Click to start a wall, click again for each corner. Esc to finish. Hold Alt for angled walls.</span>}
        {tool === 'door' && <span>Click on a wall to add a door.</span>}
        {tool === 'window' && <span>Click on a wall to add a window.</span>}
        {tool === 'dim' && <span>{dimFirst ? 'Now click the second wall.' : 'Click the first of two parallel walls.'}</span>}
        {(tool === 'room' || tool === 'note') && <span>Click where the {tool} label goes.</span>}
        {cursor && <span className="coords">{Math.round(vs.s * 100) / 100} px/in</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- hit targets (plans)

function PlanHits(props: { pd: PlanDerived; plan: Plan; sel: Selection | null; sw: (n: number) => number; startMove: (s: Selection) => (e: RPE) => void; tool: string; dimFirst: string | null; onPick: (s: Selection) => void }) {
  const { pd, sel, sw, startMove, tool, dimFirst } = props;
  const isSel = (k: string, id: string) => sel?.kind === k && sel.id === id;
  const blue = '#1857b8';
  const items: ReactNode[] = [];
  const passive = tool !== 'select';
  for (const r of pd.rooms) {
    if (!r.labelIds[0]) continue;
    const s = { kind: 'room' as const, id: r.labelIds[0] };
    items.push(
      <rect key={`r${r.id}`} x={r.labelAt.x - sw(40)} y={r.labelAt.y - sw(14)} width={sw(80)} height={sw(40)} fill={isSel('room', s.id) ? 'rgba(24,87,184,.12)' : 'transparent'} stroke={isSel('room', s.id) ? blue : 'none'} strokeWidth={sw(1)} onPointerDown={startMove(s)} style={{ pointerEvents: passive ? 'none' : 'all', cursor: 'move' }} />
    );
  }
  for (const cg of pd.cabinets.values())
    items.push(<polygon key={`c${cg.id}`} points={cg.poly.map((p) => `${p.x},${p.y}`).join(' ')} fill={isSel('cabinet', cg.id) ? 'rgba(24,87,184,.15)' : 'transparent'} stroke={isSel('cabinet', cg.id) ? blue : 'none'} strokeWidth={sw(2)} onPointerDown={startMove({ kind: 'cabinet', id: cg.id })} style={{ pointerEvents: passive ? 'none' : 'all' }} />);
  for (const sg of pd.stairs.values()) {
    const r = sg.rect;
    items.push(<rect key={`s${sg.id}`} x={r.x1} y={r.y1} width={r.x2 - r.x1} height={r.y2 - r.y1} fill={isSel('stair', sg.id) ? 'rgba(24,87,184,.12)' : 'transparent'} stroke={isSel('stair', sg.id) ? blue : 'none'} strokeWidth={sw(2)} onPointerDown={startMove({ kind: 'stair', id: sg.id })} style={{ pointerEvents: passive ? 'none' : 'all', cursor: 'move' }} />);
  }
  for (const fg of pd.fixtures.values())
    items.push(<polygon key={`f${fg.id}`} points={fg.corners.map((p) => `${p.x},${p.y}`).join(' ')} fill={isSel('fixture', fg.id) ? 'rgba(24,87,184,.15)' : 'transparent'} stroke={isSel('fixture', fg.id) ? blue : 'none'} strokeWidth={sw(2)} onPointerDown={startMove({ kind: 'fixture', id: fg.id })} style={{ pointerEvents: passive ? 'none' : 'all', cursor: 'move' }} />);
  for (const wg of pd.walls.values()) {
    const s = isSel('wall', wg.id) || dimFirst === wg.id;
    const est = pd.estimatedWalls.has(wg.id);
    items.push(
      <line key={`w${wg.id}`} x1={wg.a.x} y1={wg.a.y} x2={wg.b.x} y2={wg.b.y} stroke={s ? blue : est ? 'rgba(224,138,0,.0)' : 'transparent'} strokeOpacity={s ? 0.6 : 1} strokeWidth={Math.max(wg.thickness, sw(10))} onPointerDown={(e) => { if (tool === 'select') { e.stopPropagation(); props.onPick({ kind: 'wall', id: wg.id }); } }} style={{ pointerEvents: tool === 'select' ? 'stroke' : 'none', cursor: 'pointer' }} />
    );
  }
  for (const og of pd.openings.values()) {
    const t = og.wall.thickness / 2 + sw(3);
    const n = og.wall.normal;
    const pts = [
      { x: og.p1.x + n.x * t, y: og.p1.y + n.y * t },
      { x: og.p2.x + n.x * t, y: og.p2.y + n.y * t },
      { x: og.p2.x - n.x * t, y: og.p2.y - n.y * t },
      { x: og.p1.x - n.x * t, y: og.p1.y - n.y * t },
    ];
    items.push(<polygon key={`o${og.id}`} points={pts.map((p) => `${p.x},${p.y}`).join(' ')} fill={isSel('opening', og.id) ? 'rgba(24,87,184,.3)' : 'transparent'} stroke={isSel('opening', og.id) ? blue : 'none'} strokeWidth={sw(1.5)} onPointerDown={startMove({ kind: 'opening', id: og.id })} style={{ pointerEvents: passive ? 'none' : 'all', cursor: 'ew-resize' }} />);
  }
  for (const dg of pd.dims.values()) {
    if (!isFinite(dg.measured) || dg.status === 'unattached') continue;
    const s = isSel('dim', dg.id);
    items.push(<line key={`d${dg.id}`} x1={dg.p1.x} y1={dg.p1.y} x2={dg.p2.x} y2={dg.p2.y} stroke={s ? blue : 'transparent'} strokeOpacity={0.5} strokeWidth={sw(s ? 6 : 10)} onPointerDown={startMove({ kind: 'dim', id: dg.id })} style={{ pointerEvents: passive ? 'none' : 'stroke', cursor: dg.dim.axis === 'x' ? 'ns-resize' : 'ew-resize' }} />);
  }
  for (const n of props.plan.notes) {
    const g = pd.notes.get(n.id);
    if (!g) continue;
    items.push(<rect key={`t${n.id}`} x={g.at.x - sw(30)} y={g.at.y - sw(8)} width={sw(60)} height={sw(16)} fill={isSel('note', n.id) ? 'rgba(24,87,184,.15)' : 'transparent'} onPointerDown={startMove({ kind: 'note', id: n.id })} style={{ pointerEvents: passive ? 'none' : 'all', cursor: 'move' }} />);
  }
  // node handles for the selected wall
  if (sel?.kind === 'wall' || sel?.kind === 'node') {
    const w = sel.kind === 'wall' ? props.plan.walls.find((x) => x.id === sel.id) : null;
    const ids = w ? [w.a, w.b] : sel.kind === 'node' ? [sel.id] : [];
    for (const id of ids) {
      const p = pd.nodes.get(id);
      if (!p) continue;
      items.push(<circle key={`n${id}`} cx={p.x} cy={p.y} r={sw(6)} fill={isSel('node', id) ? blue : '#fff'} stroke={blue} strokeWidth={sw(2)} onPointerDown={startMove({ kind: 'node', id })} style={{ cursor: 'move' }} />);
    }
  }
  // unattached dimensions: show where they were drawn, dashed red
  return <g>{items}</g>;
}

// ---------------------------------------------------------------- hit targets (details)

function DetailHits(props: { dd: DetailDerived; drawing: Drawing; sel: Selection | null; sw: (n: number) => number; onPick: (s: Selection) => void }) {
  const { dd, drawing, sel, sw } = props;
  const blue = '#1857b8';
  const det = drawing.detail!;
  return (
    <g>
      {det.prims.map((pr) => {
        const g = primGeom(pr, dd.pts);
        const s = sel?.kind === 'dprim' && sel.id === pr.id;
        const common = { fill: 'none', stroke: s ? blue : 'transparent', strokeOpacity: 0.6, strokeWidth: sw(s ? 4 : 10), style: { pointerEvents: 'stroke' as const, cursor: 'pointer' }, onPointerDown: (e: RPE) => { e.stopPropagation(); props.onPick({ kind: 'dprim', id: pr.id }); } };
        if (g.kind === 'ellipse') return <ellipse key={pr.id} cx={g.c.x} cy={g.c.y} rx={g.rx} ry={g.ry} {...common} />;
        return <polyline key={pr.id} points={[...g.pts, ...(g.closed ? [g.pts[0]] : [])].map((p) => `${p.x},${p.y}`).join(' ')} {...common} />;
      })}
      {det.dims.map((dm) => {
        const g = dd.dims.get(dm.id);
        if (!g || g.status === 'unattached') return null;
        const s = sel?.kind === 'ddim' && sel.id === dm.id;
        return <line key={dm.id} x1={g.p1.x} y1={g.p1.y} x2={g.p2.x} y2={g.p2.y} stroke={s ? blue : 'transparent'} strokeOpacity={0.5} strokeWidth={sw(s ? 6 : 12)} style={{ pointerEvents: 'stroke', cursor: 'pointer' }} onPointerDown={(e) => { e.stopPropagation(); props.onPick({ kind: 'ddim', id: dm.id }); }} />;
      })}
      {det.labels.map((l) => {
        const g = dd.labels.get(l.id);
        if (!g) return null;
        const s = sel?.kind === 'dlabel' && sel.id === l.id;
        return <rect key={l.id} x={g.at.x - sw(40)} y={g.at.y - sw(9)} width={sw(80)} height={sw(18)} fill={s ? 'rgba(24,87,184,.15)' : 'transparent'} style={{ cursor: 'pointer' }} onPointerDown={(e) => { e.stopPropagation(); props.onPick({ kind: 'dlabel', id: l.id }); }} />;
      })}
    </g>
  );
}

export { defaultExteriorTypeId };
