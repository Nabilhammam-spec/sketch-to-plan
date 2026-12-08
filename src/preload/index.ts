import { contextBridge, ipcRenderer } from 'electron';
import type { S2PApi } from '../core/api';

const api: S2PApi = {
  platform: process.platform,
  isElectron: true,
  keyStatus: () => ipcRenderer.invoke('key:status'),
  setKey: (k) => ipcRenderer.invoke('key:set', k),
  clearKey: () => ipcRenderer.invoke('key:clear'),
  testKey: (m) => ipcRenderer.invoke('key:test', m),
  triage: (img, s) => ipcRenderer.invoke('ai:triage', img, s),
  plan: (img, kind, hint, s) => ipcRenderer.invoke('ai:plan', img, kind, hint, s),
  detail: (img, hint, s) => ipcRenderer.invoke('ai:detail', img, hint, s),
  read: (crops, ctx, s) => ipcRenderer.invoke('ai:read', crops, ctx, s),
  cancelAi: () => ipcRenderer.invoke('ai:cancel'),
  openImages: () => ipcRenderer.invoke('file:openImages'),
  convertImage: (name, bytes) => ipcRenderer.invoke('image:convert', name, bytes),
  autosaveWrite: (p) => ipcRenderer.invoke('autosave:write', p),
  autosaveRead: () => ipcRenderer.invoke('autosave:read'),
  autosaveClear: () => ipcRenderer.invoke('autosave:clear'),
  log: (level, msg) => ipcRenderer.invoke('log:write', level, msg),
  openLogs: () => ipcRenderer.invoke('logs:open'),
  openExternal: (url) => ipcRenderer.invoke('shell:external', url),
  openProject: (p) => ipcRenderer.invoke('file:open', p),
  saveProject: (proj, p) => ipcRenderer.invoke('file:save', proj, p),
  exportPdf: (svgs, w, h, name) => ipcRenderer.invoke('export:pdf', svgs, w, h, name),
  exportFiles: (files, title) => ipcRenderer.invoke('export:files', files, title),
  openPath: (p) => ipcRenderer.invoke('shell:open', p),
  recent: () => ipcRenderer.invoke('file:recent'),
  onMenu: (cb) => {
    const h = (_: unknown, cmd: string) => cb(cmd);
    ipcRenderer.on('menu', h);
    return () => ipcRenderer.removeListener('menu', h);
  },
  onOpenFile: (cb) => {
    const h = (_: unknown, p: string) => cb(p);
    ipcRenderer.on('open-file', h);
    return () => ipcRenderer.removeListener('open-file', h);
  },
};

contextBridge.exposeInMainWorld('s2p', api);
