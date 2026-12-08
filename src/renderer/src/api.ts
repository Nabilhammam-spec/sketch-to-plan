// window.s2p in Electron; a limited browser fallback otherwise (used for UI previews and demos).
import type { S2PApi, Result } from '@core/api';
import type { Project } from '@core/types';

declare global {
  interface Window {
    s2p?: S2PApi;
  }
}

const noAi = <T,>(): Promise<Result<T>> => Promise.resolve({ ok: false, error: 'Sketch recognition runs in the desktop app (it needs the API key stored there).', kind: 'nokey' });

function download(name: string, blob: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}

const readDataUrl = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = rej;
    r.readAsDataURL(f);
  });

const browserApi: S2PApi = {
  platform: 'web',
  isElectron: false,
  keyStatus: async () => ({ stored: false, encryption: false, env: false }),
  setKey: async () => ({ ok: false, error: 'Keys can only be stored in the desktop app.', kind: 'other' }),
  clearKey: async () => {},
  testKey: noAi,
  triage: noAi,
  plan: noAi,
  detail: noAi,
  read: noAi,
  cancelAi: async () => {},
  openImages: async () => ({ files: await Promise.all((await pickFiles('image/*,.heic,.heif', true)).map(async (f) => ({ name: f.name, dataUrl: await readDataUrl(f) }))), errors: [] }),
  convertImage: async () => ({ ok: false, error: 'HEIC photos can only be converted in the desktop app.', kind: 'other' }),
  autosaveWrite: async (p: Project) => {
    try {
      localStorage.setItem('s2p.autosave', JSON.stringify({ project: p, savedAt: new Date().toISOString() }));
    } catch {
      /* quota: browser preview only */
    }
    return { ok: true, value: undefined };
  },
  autosaveRead: async () => {
    try {
      return JSON.parse(localStorage.getItem('s2p.autosave') ?? 'null');
    } catch {
      return null;
    }
  },
  autosaveClear: async () => localStorage.removeItem('s2p.autosave'),
  log: async (level, msg) => console[level === 'info' ? 'log' : level](msg),
  openLogs: async () => {},
  openExternal: async (url) => void window.open(url, '_blank'),
  openProject: async () => {
    const [f] = await pickFiles('.s2p,.json', false);
    if (!f) return { ok: true, value: null };
    try {
      const text = await f.text();
      return { ok: true, value: { path: f.name, project: JSON.parse(text) as Project } };
    } catch (e) {
      return { ok: false, error: 'Only plain JSON projects can be opened in the browser preview.', kind: 'other' };
    }
  },
  saveProject: async (p: Project) => {
    download(`${p.info.name || 'project'}.json`, new Blob([JSON.stringify(p)], { type: 'application/json' }));
    return { ok: true, value: null };
  },
  exportPdf: async (svgs, w, h) => {
    const wnd = window.open('', '_blank');
    if (!wnd) return { ok: false, error: 'Pop-up blocked', kind: 'other' };
    wnd.document.write(`<html><head><style>@page{size:${w}in ${h}in;margin:0}body{margin:0}div{page-break-after:always}</style></head><body>${svgs.map((s) => `<div>${s}</div>`).join('')}</body></html>`);
    wnd.document.close();
    setTimeout(() => wnd.print(), 500);
    return { ok: true, value: null };
  },
  exportFiles: async (files) => {
    for (const f of files) download(f.name, new Blob([f.content], { type: 'text/plain' }));
    return { ok: true, value: null };
  },
  openPath: async () => {},
  recent: async () => [],
  onMenu: () => () => {},
  onOpenFile: () => () => {},
};

export const api: S2PApi = window.s2p ?? browserApi;
