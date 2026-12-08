// Electron main process: window, menu, API key storage, AI calls, project files, PDF/DXF export.
import { app, BrowserWindow, ipcMain, dialog, Menu, safeStorage, shell } from 'electron';
import { join, basename, dirname, extname } from 'node:path';
import { promises as fs, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import { photoToDataUrl } from './photos';
import type { Project } from '../core/types';
import type { Img, AiOpts, Result } from '../core/api';
import { AiError, triage, recognizePlan, recognizeDetail, readCrops, testKey } from './ai';

let win: BrowserWindow | null = null;
let pendingOpen: string | null = process.argv.find((a) => a.toLowerCase().endsWith('.s2p')) ?? null;
const userFile = (n: string) => join(app.getPath('userData'), n);

// ------------------------------------------------------------------ logging + crash safety
// Errors go to <userData>/logs/app.log (Help → Open Log Folder) instead of taking the app down.
const logDir = () => join(app.getPath('userData'), 'logs');
async function log(level: 'info' | 'warn' | 'error', msg: string) {
  try {
    await fs.mkdir(logDir(), { recursive: true });
    const f = join(logDir(), 'app.log');
    const st = await fs.stat(f).catch(() => null);
    if (st && st.size > 2_000_000) await fs.rename(f, join(logDir(), 'app.old.log')).catch(() => {});
    await fs.appendFile(f, `${new Date().toISOString()} [${level}] ${msg}\n`);
  } catch {
    /* logging must never throw */
  }
  if (level === 'error') console.error(msg);
}
const errText = (e: unknown) => (e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e));
process.on('uncaughtException', (e) => log('error', `uncaught: ${errText(e)}`));
process.on('unhandledRejection', (e) => log('error', `unhandled rejection: ${errText(e)}`));


// ------------------------------------------------------------------ api key (Windows DPAPI via safeStorage)

// Load ANTHROPIC_API_KEY=... from a .env file, first match wins (loadEnvFile never overwrites a set variable):
//   1. <userData>/.env  — lets the installed app's key be changed without rebuilding
//   2. the .env bundled into the installer (resources/.env, copied from the project root at build time)
//   3. in development, the git-ignored .env in the project root
// A key saved in Settings still takes precedence over all of these.
const envFiles = app.isPackaged ? [userFile('.env'), join(process.resourcesPath, '.env')] : [join(app.getAppPath(), '.env')];
for (const envFile of envFiles) {
  if (!existsSync(envFile)) continue;
  try {
    process.loadEnvFile(envFile);
  } catch (e) {
    log('warn', `Could not read ${envFile}: ${errText(e)}`);
  }
}

async function readKey(): Promise<string | null> {
  try {
    const buf = await fs.readFile(userFile('api-key.bin'));
    if (!safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(buf);
  } catch {
    return null;
  }
}

async function apiKey(): Promise<string | null> {
  return (await readKey()) ?? null; // null => SDK default credentials (env var / ant auth login)
}

function wrap<T>(fn: () => Promise<T>): Promise<Result<T>> {
  return fn().then(
    (value) => ({ ok: true as const, value }),
    (e) => {
      const kind = e instanceof AiError ? e.kind : 'other';
      if (kind !== 'cancelled') log(kind === 'other' ? 'error' : 'warn', `${kind}: ${errText(e)}`);
      return { ok: false as const, error: e instanceof Error ? e.message : String(e), kind };
    }
  );
}

let aiAbort = new AbortController();

// ------------------------------------------------------------------ project files (.s2p = zip)

async function saveProject(project: Project, path: string) {
  const zip = new JSZip();
  const copy: Project = JSON.parse(JSON.stringify(project));
  for (const d of copy.drawings) {
    if (d.sketch?.dataUrl?.startsWith('data:')) {
      const m = /^data:(image\/\w+);base64,(.*)$/.exec(d.sketch.dataUrl);
      if (m) {
        const ext = m[1] === 'image/png' ? 'png' : 'jpg';
        const name = `images/${d.id}.${ext}`;
        zip.file(name, m[2], { base64: true });
        d.sketch.dataUrl = `zip:${name}`;
      }
    }
  }
  (copy.images3d ?? []).forEach((im, i) => {
    const m = /^data:(image\/\w+);base64,(.*)$/.exec(im.dataUrl);
    if (m) {
      const name = `images/3d-${i}.png`;
      zip.file(name, m[2], { base64: true });
      im.dataUrl = `zip:${name}`;
    }
  });
  if (copy.info.logoDataUrl?.startsWith('data:')) {
    const m = /^data:(image\/[\w+.-]+);base64,(.*)$/.exec(copy.info.logoDataUrl);
    if (m) {
      zip.file('images/logo', m[2], { base64: true });
      copy.info.logoDataUrl = `zip:images/logo;${m[1]}`;
    }
  }
  zip.file('project.json', JSON.stringify(copy, null, 1));
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const tmp = `${path}.tmp`;
  await fs.writeFile(tmp, buf);
  await fs.rename(tmp, path);
  await addRecent(path);
}

async function loadProject(path: string): Promise<Project> {
  let buf: Buffer;
  try {
    buf = await fs.readFile(path);
  } catch {
    throw new Error(`The file "${basename(path)}" could not be found or opened. It may have been moved or deleted.`);
  }
  let zip: JSZip, p: Project;
  try {
    zip = await JSZip.loadAsync(buf);
    const json = await zip.file('project.json')?.async('string');
    if (!json) throw new Error('missing project.json');
    p = JSON.parse(json) as Project;
    if (!p || !Array.isArray(p.drawings) || !p.settings || !p.info) throw new Error('missing fields');
  } catch (e) {
    log('warn', `open ${path}: ${errText(e)}`);
    throw new Error(`"${basename(path)}" is not a Sketch to Plan project, or the file is damaged.`);
  }
  // fill anything an older or hand-edited file lacks
  p.wallTypes ??= [];
  for (const d of p.drawings) {
    d.readings ??= [];
    d.dismissedFlags ??= [];
  }
  p.info.revisions ??= [];
  const resolve = async (ref: string, mime?: string) => {
    const [name, m] = ref.slice(4).split(';');
    const f = zip.file(name);
    if (!f) return '';
    const b64 = await f.async('base64');
    const type = m ?? mime ?? (name.endsWith('.png') ? 'image/png' : 'image/jpeg');
    return `data:${type};base64,${b64}`;
  };
  for (const d of p.drawings) if (d.sketch?.dataUrl?.startsWith('zip:')) d.sketch.dataUrl = await resolve(d.sketch.dataUrl);
  for (const im of p.images3d ?? []) if (im.dataUrl.startsWith('zip:')) im.dataUrl = await resolve(im.dataUrl, 'image/png');
  if (p.info.logoDataUrl?.startsWith('zip:')) p.info.logoDataUrl = await resolve(p.info.logoDataUrl);
  await addRecent(path);
  return p;
}

async function recent(): Promise<string[]> {
  try {
    const list = JSON.parse(await fs.readFile(userFile('recent.json'), 'utf8')) as string[];
    return list.filter((p) => existsSync(p));
  } catch {
    return [];
  }
}
async function addRecent(path: string) {
  const list = [path, ...(await recent()).filter((p) => p !== path)].slice(0, 10);
  await fs.writeFile(userFile('recent.json'), JSON.stringify(list));
  app.addRecentDocument(path);
}

// ------------------------------------------------------------------ PDF

async function exportPdf(svgs: string[], w: number, h: number, out: string) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${w}in ${h}in; margin: 0 }
html, body { margin: 0; padding: 0; }
.page { width: ${w}in; height: ${h}in; overflow: hidden; page-break-after: always; break-after: page; }
.page:last-child { page-break-after: auto; break-after: auto; }
.page > svg { display: block; width: ${w}in; height: ${h}in; }
</style></head><body>${svgs.map((s) => `<div class="page">${s}</div>`).join('')}</body></html>`;
  const tmp = join(tmpdir(), `s2p-export-${Date.now()}.html`);
  await fs.writeFile(tmp, html, 'utf8');
  const pw = new BrowserWindow({ show: false, webPreferences: { offscreen: false, sandbox: true } });
  try {
    await pw.loadFile(tmp);
    await new Promise((r) => setTimeout(r, 300));
    const pdf = await pw.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, pageSize: { width: w, height: h }, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
    await fs.writeFile(out, pdf);
  } finally {
    pw.destroy();
    fs.unlink(tmp).catch(() => {});
  }
}

// ------------------------------------------------------------------ IPC

function registerIpc() {
  ipcMain.handle('key:status', async () => ({ stored: existsSync(userFile('api-key.bin')), encryption: safeStorage.isEncryptionAvailable(), env: !!process.env.ANTHROPIC_API_KEY }));
  ipcMain.handle('key:set', (_e, key: string) =>
    wrap(async () => {
      const k = String(key ?? '').trim().replace(/^["']|["']$/g, '');
      if (!k) throw new Error('Paste your API key first.');
      if (/\s/.test(k)) throw new Error('The key should not contain spaces. Copy it again from the Anthropic Console.');
      if (!k.startsWith('sk-ant-')) throw new Error('That does not look like an Anthropic API key (it should start with "sk-ant-").');
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer, so the key cannot be saved safely.');
      await fs.writeFile(userFile('api-key.bin'), safeStorage.encryptString(k));
    })
  );
  ipcMain.handle('key:clear', async () => {
    await fs.unlink(userFile('api-key.bin')).catch(() => {});
  });
  ipcMain.handle('key:test', async (_e, model: string) => wrap(async () => testKey(await apiKey(), model)));
  ipcMain.handle('ai:triage', async (_e, img: Img, s: AiOpts) => wrap(async () => triage(await apiKey(), s, img, aiAbort.signal)));
  ipcMain.handle('ai:plan', async (_e, img: Img, kind: 'floor-plan' | 'enlarged-plan' | 'site-plan', hint: string, s: AiOpts) => wrap(async () => recognizePlan(await apiKey(), s, img, kind, hint, aiAbort.signal)));
  ipcMain.handle('ai:detail', async (_e, img: Img, hint: string, s: AiOpts) => wrap(async () => recognizeDetail(await apiKey(), s, img, hint, aiAbort.signal)));
  ipcMain.handle('ai:read', async (_e, crops: Img[], ctx: string[], s: AiOpts) => wrap(async () => readCrops(await apiKey(), s, crops, ctx, aiAbort.signal)));
  ipcMain.handle('ai:cancel', async () => {
    aiAbort.abort();
    aiAbort = new AbortController();
  });

  ipcMain.handle('file:openImages', async () => {
    const files: { name: string; dataUrl: string }[] = [];
    const errors: { name: string; message: string }[] = [];
    try {
      const r = await dialog.showOpenDialog(win!, { title: 'Import sketch photos', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Photos', extensions: ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp'] }] });
      if (r.canceled) return { files, errors };
      for (const f of r.filePaths) {
        try {
          const buf = await fs.readFile(f);
          if (buf.length > 60_000_000) throw new Error('The file is larger than 60 MB. Use a smaller photo.');
          files.push({ name: basename(f), dataUrl: await photoToDataUrl(buf, f, (m) => log('warn', m)) });
        } catch (e) {
          log('warn', `import ${f}: ${errText(e)}`);
          errors.push({ name: basename(f), message: e instanceof Error ? e.message : String(e) });
        }
      }
    } catch (e) {
      log('error', `openImages: ${errText(e)}`);
      errors.push({ name: '', message: 'The photos could not be opened.' });
    }
    return { files, errors };
  });
  ipcMain.handle('image:convert', (_e, name: string, bytes: Uint8Array) => wrap(async () => photoToDataUrl(Buffer.from(bytes), name, (m) => log('warn', m))));
  ipcMain.handle('log:write', (_e, level: 'info' | 'warn' | 'error', msg: string) => log(level, `[window] ${String(msg).slice(0, 8000)}`));
  ipcMain.handle('logs:open', async () => {
    await fs.mkdir(logDir(), { recursive: true });
    await shell.openPath(logDir());
  });
  // only Anthropic Console pages can be opened this way (sign-up, keys, billing)
  ipcMain.handle('shell:external', async (_e, url: string) => {
    if (/^https:\/\/(console|platform)\.(anthropic\.com|claude\.com)\//.test(url)) await shell.openExternal(url);
  });
  // autosave: a crash or power cut loses at most a few seconds of work
  ipcMain.handle('autosave:write', (_e, project: Project) => wrap(async () => saveProject(project, userFile('autosave.s2p'))));
  ipcMain.handle('autosave:read', async () => {
    const f = userFile('autosave.s2p');
    if (!existsSync(f)) return null;
    try {
      const st = await fs.stat(f);
      return { project: await loadProject(f), savedAt: st.mtime.toISOString() };
    } catch (e) {
      log('warn', `autosave unreadable: ${errText(e)}`);
      return null;
    }
  });
  ipcMain.handle('autosave:clear', async () => {
    await fs.unlink(userFile('autosave.s2p')).catch(() => {});
  });
  ipcMain.handle('file:open', (_e, path?: string) =>
    wrap(async () => {
      let p = path;
      if (!p) {
        const r = await dialog.showOpenDialog(win!, { title: 'Open project', properties: ['openFile'], filters: [{ name: 'Sketch to Plan project', extensions: ['s2p'] }] });
        if (r.canceled || !r.filePaths[0]) return null;
        p = r.filePaths[0];
      }
      return { path: p, project: await loadProject(p) };
    })
  );
  ipcMain.handle('file:save', (_e, project: Project, path: string | null) =>
    wrap(async () => {
      let p = path;
      if (!p) {
        const r = await dialog.showSaveDialog(win!, { title: 'Save project', defaultPath: `${(project.info.name || 'Project').replace(/[\\/:*?"<>|]/g, '')}.s2p`, filters: [{ name: 'Sketch to Plan project', extensions: ['s2p'] }] });
        if (r.canceled || !r.filePath) return null;
        p = r.filePath;
      }
      await saveProject(project, p);
      return p;
    })
  );
  ipcMain.handle('file:recent', () => recent());
  ipcMain.handle('export:pdf', (_e, svgs: string[], w: number, h: number, name: string) =>
    wrap(async () => {
      const r = await dialog.showSaveDialog(win!, { title: 'Export PDF drawing set', defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '')}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
      if (r.canceled || !r.filePath) return null;
      await exportPdf(svgs, w, h, r.filePath);
      return r.filePath;
    })
  );
  ipcMain.handle('export:files', (_e, files: { name: string; content: string }[], title: string) =>
    wrap(async () => {
      const r = await dialog.showOpenDialog(win!, { title, properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      for (const f of files) await fs.writeFile(join(r.filePaths[0], f.name.replace(/[\\/:*?"<>|]/g, '_')), f.content, 'utf8');
      return r.filePaths[0];
    })
  );
  ipcMain.handle('shell:open', async (_e, p: string) => {
    if (existsSync(p)) await shell.openPath(p);
  });
}

// ------------------------------------------------------------------ window + menu

function send(cmd: string) {
  win?.webContents.send('menu', cmd);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: '&File',
      submenu: [
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('saveAs') },
        { type: 'separator' },
        { label: 'Import Sketch Photos…', accelerator: 'CmdOrCtrl+I', click: () => send('import') },
        { label: 'Open Demo Project', click: () => send('demo') },
        { type: 'separator' },
        { label: 'Export PDF Drawing Set…', accelerator: 'CmdOrCtrl+P', click: () => send('exportPdf') },
        { label: 'Export DXF (CAD)…', click: () => send('exportDxf') },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: 'Exit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('undo') },
        { label: 'Redo', accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', click: () => send('redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { label: 'Delete Selected', accelerator: 'Delete', click: () => send('delete'), registerAccelerator: false },
      ],
    },
    {
      label: '&View',
      submenu: [
        { label: 'Review', accelerator: 'CmdOrCtrl+1', click: () => send('view:review') },
        { label: 'Sheets', accelerator: 'CmdOrCtrl+2', click: () => send('view:sheets') },
        { label: '3D', accelerator: 'CmdOrCtrl+3', click: () => send('view:3d') },
        { type: 'separator' },
        { label: 'Zoom to Fit', accelerator: 'CmdOrCtrl+0', click: () => send('zoomFit') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: '&Help',
      submenu: [
        { label: 'Open Log Folder', click: () => shell.openPath(logDir()) },
        { type: 'separator' },
        { label: 'About Sketch to Plan', click: () => send('about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'Sketch to Plan',
    backgroundColor: '#f3f2ee',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => {
    win!.maximize();
    win!.show();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // the window blocks closing while there are unsaved changes; ask instead of silently refusing
  win.webContents.on('will-prevent-unload', (e) => {
    const r = dialog.showMessageBoxSync(win!, {
      type: 'question',
      title: 'Sketch to Plan',
      message: 'You have unsaved changes.',
      detail: 'Close anyway? A recovery copy is kept and will be offered the next time you open Sketch to Plan.',
      buttons: ['Close anyway', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (r === 0) e.preventDefault();
  });
  win.webContents.on('render-process-gone', async (_e, d) => {
    log('error', `window crashed: ${d.reason} (${d.exitCode})`);
    if (d.reason === 'clean-exit' || !win || win.isDestroyed()) return;
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Sketch to Plan',
      message: 'The drawing window stopped unexpectedly.',
      detail: 'Your work is saved automatically every few seconds. Click Reload to continue — you will be offered your latest work.',
      buttons: ['Reload', 'Quit'],
      defaultId: 0,
    });
    if (r.response === 0) win.reload();
    else app.quit();
  });
  win.on('unresponsive', async () => {
    log('warn', 'window unresponsive');
    if (!win) return;
    const r = await dialog.showMessageBox(win, { type: 'warning', title: 'Sketch to Plan', message: 'Sketch to Plan is not responding.', detail: 'It may be busy with a large drawing. You can wait, or reload the window (your work is autosaved).', buttons: ['Wait', 'Reload'], defaultId: 0 });
    if (r.response === 1) win.reload();
  });
  win.webContents.on('did-finish-load', () => {
    if (pendingOpen) {
      win!.webContents.send('open-file', pendingOpen);
      pendingOpen = null;
    }
  });
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(__dirname, '../renderer/index.html'));
}

// Headless command line:
//   SketchToPlan --export-pdf <out.pdf> [<project.s2p>]   render the sheet set without opening a window
//   SketchToPlan --write-demo <out.s2p>                   save the demo project
// Without a project, --export-pdf uses the built-in demo project.
const cliArg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv.slice(i + 1).filter((a) => !a.startsWith('--')) : null;
};
const cliExport = cliArg('--export-pdf');
const cliDemo = cliArg('--write-demo');

async function runCli(): Promise<number> {
  const { demoProject } = await import('../core/demo/demo');
  const { renderSheetSet, SHEET_DIMS } = await import('../core/render/sheets');
  if (cliDemo) {
    if (!cliDemo[0]) throw new Error('--write-demo needs an output path');
    await saveProject(demoProject(), cliDemo[0]);
    console.log(`wrote ${cliDemo[0]}`);
  }
  if (cliExport) {
    const [out, src] = cliExport;
    if (!out) throw new Error('--export-pdf needs an output path');
    const project = src ? await loadProject(src) : demoProject();
    const { svgs, flags } = renderSheetSet(project, { includeIssues: true, include3d: true });
    const [w, h] = SHEET_DIMS[project.settings.sheetSize];
    await exportPdf(svgs, w, h, out);
    console.log(`wrote ${out}: ${svgs.length} sheets, ${w}x${h} in, ${flags.length} review item(s)`);
  }
  return 0;
}

if (cliExport || cliDemo) {
  app.whenReady().then(() =>
    runCli()
      .then((code) => app.exit(code))
      .catch((e) => {
        console.error(e instanceof Error ? e.message : e);
        app.exit(1);
      })
  );
} else if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv) => {
    const f = argv.find((a) => a.toLowerCase().endsWith('.s2p'));
    if (f) win?.webContents.send('open-file', f);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.on('open-file', (e, path) => {
    e.preventDefault();
    if (win) win.webContents.send('open-file', path);
    else pendingOpen = path;
  });
  app.whenReady().then(() => {
    log('info', `start v${app.getVersion()} ${process.platform}`);
    app.setAppUserModelId('com.sketchtoplan.app');
    registerIpc();
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

export { dirname };
