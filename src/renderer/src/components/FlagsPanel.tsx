// Issues found while solving: dimension conflicts, estimates, code checks, uncertain readings.
import { useState } from 'react';
import type { Drawing, Flag } from '@core/types';
import { useStore } from '../store';
import { useSolved, applyFlagAction, selectById } from '../actions';

const ICON = { error: '⛔', warning: '⚠', info: 'ℹ' } as const;

export function FlagsPanel({ drawing }: { drawing: Drawing }) {
  const solved = useSolved();
  const [showDismissed, setShowDismissed] = useState(false);
  const [showInfo, setShowInfo] = useState(true);
  const all: Flag[] = solved.plans.get(drawing.id)?.flags ?? solved.details.get(drawing.id)?.flags ?? [];
  const dismissed = (f: Flag) => drawing.dismissedFlags.includes(f.key);
  const list = all.filter((f) => (showDismissed || !dismissed(f)) && (showInfo || f.severity !== 'info'));
  const order = { error: 0, warning: 1, info: 2 };
  list.sort((a, b) => order[a.severity] - order[b.severity]);
  const pending = drawing.readings.filter((r) => !r.accepted && r.confidence < 0.8).length;

  const go = (f: Flag) => {
    const st = useStore.getState();
    if (f.refs[0]) selectById(drawing.id, f.refs[0]);
    if (f.at) st.set({ focus: { x: f.at.x, y: f.at.y, tick: Date.now() } });
  };

  return (
    <div className="flags">
      <div className="flags-head">
        <h3>
          Review <span className="muted">({all.filter((f) => !dismissed(f) && f.severity !== 'info').length} to check)</span>
        </h3>
        <label className="check small">
          <input type="checkbox" checked={showInfo} onChange={(e) => setShowInfo(e.target.checked)} /> notes
        </label>
        <label className="check small">
          <input type="checkbox" checked={showDismissed} onChange={(e) => setShowDismissed(e.target.checked)} /> resolved
        </label>
      </div>
      {pending > 0 && (
        <div className="flag readcheck" onClick={() => useStore.getState().set({ dialog: 'readcheck' })}>
          <span className="ico">✎</span>
          <div>
            <b>{pending} handwritten value(s) to confirm.</b> Open the side-by-side check →
          </div>
        </div>
      )}
      {!list.length && <p className="muted pad">Nothing to review. Written dimensions agree with each other.</p>}
      {list.map((f) => (
        <div key={f.key} className={`flag sev-${f.severity} ${dismissed(f) ? 'dismissed' : ''}`} onClick={() => go(f)}>
          <span className="ico">{ICON[f.severity]}</span>
          <div className="flag-body">
            <div>{f.message}</div>
            {!dismissed(f) && (
              <div className="btnrow">
                {f.options.map((o, i) => (
                  <button
                    key={i}
                    className="small"
                    onClick={(e) => {
                      e.stopPropagation();
                      applyFlagAction(drawing.id, o.action);
                    }}>
                    {o.label}
                  </button>
                ))}
                {!f.options.some((o) => o.action.type === 'dismiss') && (
                  <button
                    className="small ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      applyFlagAction(drawing.id, { type: 'dismiss', key: f.key });
                    }}>
                    Mark resolved
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
