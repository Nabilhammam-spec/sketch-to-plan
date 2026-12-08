// Settings: AI connection, how sketches are read, drawing standards, title block, wall types.
import { useEffect, useState } from 'react';
import type { Project, WallType, Material } from '@core/types';
import { wallThickness, defaultWallTypes } from '@core/defaults';
import { formatInches } from '@core/units';
import { useStore, saveDefaults } from '../store';
import { api } from '../api';
import { Field, LenInput, TextInput } from './Inspector';
import { KEYS_URL } from '../errors';

type Tab = 'ai' | 'drawing' | 'titleblock' | 'walls';

const MATERIALS: Material[] = ['siding', 'brick', 'air', 'wrb', 'sheathing', 'stud', 'stud-insulated', 'gypsum', 'concrete', 'cmu'];

export function SettingsDialog() {
  const [tab, setTab] = useState<Tab>(useStore.getState().settingsTab);
  const close = () => {
    const p = useStore.getState().project;
    saveDefaults(p.settings, p.info);
    useStore.getState().set({ dialog: null });
  };
  return (
    <div className="modal-back" onClick={close}>
      <div className="modal wide settings" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Settings</h2>
          <button className="ghost" onClick={close}>
            ✕
          </button>
        </div>
        <div className="tabs">
          {(
            [
              ['ai', 'AI reading'],
              ['drawing', 'Drawing standards'],
              ['titleblock', 'Title block'],
              ['walls', 'Wall types'],
            ] as [Tab, string][]
          ).map(([k, l]) => (
            <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
              {l}
            </button>
          ))}
        </div>
        <div className="settings-body">
          {tab === 'ai' && <AiTab />}
          {tab === 'drawing' && <DrawingTab />}
          {tab === 'titleblock' && <TitleTab />}
          {tab === 'walls' && <WallsTab />}
        </div>
        <div className="modal-foot">
          <span className="muted small">Settings are saved with the project and become the defaults for new projects.</span>
          <button className="primary" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

const up = (fn: (p: Project) => void, key?: string) => useStore.getState().update(fn, key ? { coalesce: key } : undefined);

function AiTab() {
  const s = useStore((st) => st.project.settings);
  const [status, setStatus] = useState<{ stored: boolean; encryption: boolean; env: boolean } | null>(null);
  const [key, setKey] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => api.keyStatus().then(setStatus);
  useEffect(() => {
    refresh();
  }, []);
  const save = async () => {
    setBusy(true);
    setMsg(null);
    const r = await api.setKey(key);
    if (!r.ok) {
      setBusy(false);
      setMsg({ ok: false, text: r.error });
      return;
    }
    setKey('');
    refresh();
    // check it straight away so a typo is caught now, not halfway through an import
    const t = await api.testKey(s.model);
    setBusy(false);
    setMsg(t.ok ? { ok: true, text: `Key saved and working — connected to ${t.value}.` } : { ok: false, text: `Key saved, but it does not work yet: ${t.error}` });
  };
  const test = async () => {
    setBusy(true);
    setMsg(null);
    const r = await api.testKey(s.model);
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: `Connected — ${r.value} is available.` } : { ok: false, text: r.error });
  };
  return (
    <div className="form">
      <h3>Connection</h3>
      {!api.isElectron && <p className="err small">You are in the browser preview. AI reading only works in the desktop app.</p>}
      <p className="small">
        {status?.stored ? '✓ An API key is stored on this computer.' : status?.env ? '✓ Using the ANTHROPIC_API_KEY environment variable / Claude Console sign-in.' : 'Not connected yet. Paste your Anthropic API key below (create one with "Get a key").'}
      </p>
      <Field label="Anthropic API key" hint="Stored encrypted on this computer only; never saved in project files.">
        <input type="password" value={key} placeholder={status?.stored ? '•••••••• (stored)' : 'sk-ant-…'} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && key.trim() && save()} />
      </Field>
      <div className="btnrow">
        <button className="primary small" disabled={!key.trim() || busy} onClick={save}>
          Save key
        </button>
        <button className="small" disabled={busy} onClick={test}>
          {busy ? 'Checking…' : 'Test connection'}
        </button>
        <button className="small ghost" onClick={() => api.openExternal(KEYS_URL)}>
          Get a key ↗
        </button>
        {status?.stored && (
          <button
            className="small ghost"
            onClick={async () => {
              await api.clearKey();
              refresh();
              setMsg({ ok: true, text: 'Key removed.' });
            }}>
            Remove key
          </button>
        )}
      </div>
      {msg && <div className={msg.ok ? 'ok small' : 'err small'}>{msg.text}</div>}

      <h3>Reading sketches</h3>
      <Field label="Model">
        <select value={s.model} onChange={(e) => up((p) => (p.settings.model = e.target.value))}>
          <option value="claude-opus-5-5">Claude Opus 5.5 (most accurate)</option>
          <option value="claude-sonnet-5-5">Claude Sonnet 5.5 (faster, lower cost)</option>
          <option value="claude-fable-5-2">Claude Fable 5.2</option>
        </select>
      </Field>
      <Field label="Effort" hint="Higher effort reads messy sketches more carefully but takes longer.">
        <select value={s.effort} onChange={(e) => up((p) => (p.settings.effort = e.target.value as 'high'))}>
          {['low', 'medium', 'high', 'xhigh', 'max'].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </Field>
      <label className="check">
        <input type="checkbox" checked={s.consistencyRuns === 2} onChange={(e) => up((p) => (p.settings.consistencyRuns = e.target.checked ? 2 : 1))} /> Read each sketch twice and compare (recommended — disagreements are flagged)
      </label>
      <label className="check">
        <input type="checkbox" checked={s.automaticMode} onChange={(e) => up((p) => (p.settings.automaticMode = e.target.checked))} /> Automatic mode: skip the import review and read straight away
      </label>
    </div>
  );
}

function DrawingTab() {
  const s = useStore((st) => st.project.settings);
  return (
    <div className="form">
      <h3>Construction defaults</h3>
      <div className="row2">
        <Field label="Exterior finish">
          <select value={s.exteriorFinish} onChange={(e) => up((p) => (p.settings.exteriorFinish = e.target.value as 'brick'))}>
            <option value="siding">Siding</option>
            <option value="brick">Brick veneer</option>
          </select>
        </Field>
        <Field label="Exterior studs">
          <select value={s.exteriorStud} onChange={(e) => up((p) => (p.settings.exteriorStud = e.target.value as '2x4'))}>
            <option value="2x4">2x4</option>
            <option value="2x6">2x6</option>
          </select>
        </Field>
      </div>
      <div className="row2">
        <Field label="Window head height">
          <LenInput value={s.windowHeadHeight} onChange={(v) => v && up((p) => (p.settings.windowHeadHeight = v))} />
        </Field>
        <Field label="Door height">
          <LenInput value={s.doorHeight} onChange={(v) => v && up((p) => (p.settings.doorHeight = v))} />
        </Field>
      </div>
      <Field label="Code basis">
        <select value={s.codeProfile} disabled>
          <option value="IRC-2024">2024 IRC (advisory checks: stairs, egress, clearances)</option>
        </select>
      </Field>
      <h3>Dimensions</h3>
      <Field label="Conflict tolerance" hint="Written dimensions that disagree by more than this are flagged.">
        <LenInput value={s.dimTolerance} unit="in" onChange={(v) => v !== null && up((p) => (p.settings.dimTolerance = v))} />
      </Field>
      <p className="muted small">Dimensions are taken to finish faces. Written dimensions always win over the sketch; missing ones are estimated from the drawing and flagged.</p>
      <h3>Sheets</h3>
      <div className="row2">
        <Field label="Sheet size">
          <select value={s.sheetSize} onChange={(e) => up((p) => (p.settings.sheetSize = e.target.value as 'ARCH_D'))}>
            <option value="ARCH_D">ARCH D 36×24</option>
            <option value="ARCH_C">ARCH C 24×18</option>
            <option value="TABLOID">Tabloid 17×11</option>
            <option value="LETTER">Letter 11×8.5</option>
          </select>
        </Field>
        <Field label="Wall drawing">
          <select value={s.detailLevel} onChange={(e) => up((p) => (p.settings.detailLevel = e.target.value as 'clean'))}>
            <option value="clean">Clean (solid poché)</option>
            <option value="detailed">Detailed (wall layers)</option>
          </select>
        </Field>
      </div>
    </div>
  );
}

function TitleTab() {
  const info = useStore((st) => st.project.info);
  const set = (k: keyof typeof info) => (v: string) => up((p) => ((p.info as unknown as Record<string, string>)[k] = v));
  const pickLogo = async () => {
    const { files, errors } = await api.openImages();
    if (errors[0]) useStore.getState().toast(`${errors[0].name}: ${errors[0].message}`, 'error');
    if (files[0]) up((p) => (p.info.logoDataUrl = files[0].dataUrl));
  };
  return (
    <div className="form">
      <h3>Project</h3>
      <Field label="Project name">
        <TextInput value={info.name} onChange={set('name')} />
      </Field>
      <Field label="Address">
        <TextInput value={info.address} onChange={set('address')} />
      </Field>
      <Field label="Client">
        <TextInput value={info.client} onChange={set('client')} />
      </Field>
      <div className="row2">
        <Field label="Drawn by">
          <TextInput value={info.drawnBy} onChange={set('drawnBy')} />
        </Field>
        <Field label="Date">
          <input type="date" value={info.date} onChange={(e) => set('date')(e.target.value)} />
        </Field>
      </div>
      <h3>Firm</h3>
      <Field label="Firm name">
        <TextInput value={info.firmName} onChange={set('firmName')} />
      </Field>
      <Field label="Second line (address, licence, phone)">
        <TextInput value={info.firmLine2} onChange={set('firmLine2')} />
      </Field>
      <div className="field">
        <span>Logo</span>
        <div className="btnrow">
          {info.logoDataUrl && <img className="logo-prev" src={info.logoDataUrl} alt="" />}
          <button className="small" onClick={pickLogo}>
            {info.logoDataUrl ? 'Replace…' : 'Choose image…'}
          </button>
          {info.logoDataUrl && (
            <button className="small ghost" onClick={() => up((p) => (p.info.logoDataUrl = undefined))}>
              Remove
            </button>
          )}
        </div>
      </div>
      <h3>Revisions</h3>
      <table className="rev">
        <thead>
          <tr>
            <th>#</th>
            <th>Date</th>
            <th>Description</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {info.revisions.map((r, i) => (
            <tr key={i}>
              <td>
                <TextInput value={r.num} onChange={(v) => up((p) => (p.info.revisions[i].num = v))} />
              </td>
              <td>
                <input type="date" value={r.date} onChange={(e) => up((p) => (p.info.revisions[i].date = e.target.value))} />
              </td>
              <td>
                <TextInput value={r.desc} onChange={(v) => up((p) => (p.info.revisions[i].desc = v))} />
              </td>
              <td>
                <button className="ghost small" onClick={() => up((p) => p.info.revisions.splice(i, 1))}>
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="small" onClick={() => up((p) => p.info.revisions.push({ num: String(p.info.revisions.length + 1), date: new Date().toISOString().slice(0, 10), desc: '' }))}>
        + Add revision
      </button>
    </div>
  );
}

function WallsTab() {
  const types = useStore((st) => st.project.wallTypes);
  const [cur, setCur] = useState(types[0]?.id);
  const t = types.find((x) => x.id === cur);
  const upt = (fn: (w: WallType) => void) => up((p) => fn(p.wallTypes.find((x) => x.id === cur)!));
  return (
    <div className="walls-tab">
      <div className="wt-list">
        {types.map((w) => (
          <div key={w.id} className={`wt ${w.id === cur ? 'active' : ''}`} onClick={() => setCur(w.id)}>
            <b>{w.name}</b> {w.description} <span className="muted">{formatInches(wallThickness(w))}</span>
          </div>
        ))}
        <button
          className="small"
          onClick={() => {
            const id = `wt${Date.now().toString(36)}`;
            up((p) =>
              p.wallTypes.push({
                id,
                name: String.fromCharCode(65 + p.wallTypes.length),
                description: 'New wall',
                exterior: false,
                layers: [
                  { material: 'gypsum', thickness: 0.5, label: '1/2" GYP. BD.' },
                  { material: 'stud', thickness: 3.5, label: '2x4 STUDS @ 16" O.C.' },
                  { material: 'gypsum', thickness: 0.5, label: '1/2" GYP. BD.' },
                ],
              })
            );
            setCur(id);
          }}>
          + New type
        </button>
        <button
          className="small ghost"
          onClick={() => {
            if (window.confirm('Replace all wall types with the defaults?')) up((p) => (p.wallTypes = defaultWallTypes()));
          }}>
          Reset to defaults
        </button>
      </div>
      {t && (
        <div className="form">
          <div className="row2">
            <Field label="Tag">
              <TextInput value={t.name} onChange={(v) => upt((w) => (w.name = v))} />
            </Field>
            <Field label="Exterior?">
              <select value={t.exterior ? 'y' : 'n'} onChange={(e) => upt((w) => (w.exterior = e.target.value === 'y'))}>
                <option value="y">Exterior</option>
                <option value="n">Interior</option>
              </select>
            </Field>
          </div>
          <Field label="Description">
            <TextInput value={t.description} onChange={(v) => upt((w) => (w.description = v))} />
          </Field>
          <h4>Layers, outside → inside ({formatInches(wallThickness(t))} total)</h4>
          {t.layers.map((l, i) => (
            <div key={i} className="layer-row">
              <select value={l.material} onChange={(e) => upt((w) => (w.layers[i].material = e.target.value as Material))}>
                {MATERIALS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
              <LenInput value={l.thickness} unit="in" onChange={(v) => v !== null && upt((w) => (w.layers[i].thickness = v))} />
              <TextInput value={l.label} onChange={(v) => upt((w) => (w.layers[i].label = v))} />
              <button className="ghost small" disabled={i === 0} onClick={() => upt((w) => w.layers.splice(i - 1, 2, w.layers[i], w.layers[i - 1]))}>
                ↑
              </button>
              <button className="ghost small" onClick={() => upt((w) => w.layers.splice(i, 1))}>
                ×
              </button>
            </div>
          ))}
          <button className="small" onClick={() => upt((w) => w.layers.push({ material: 'gypsum', thickness: 0.5, label: '1/2" GYP. BD.' }))}>
            + Add layer
          </button>
        </div>
      )}
    </div>
  );
}
