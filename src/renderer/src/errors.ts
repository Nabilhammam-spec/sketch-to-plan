// Plain-language error handling for people who are not developers: every failure ends in a
// message that says what happened and what to do, never a stack trace or a silent no-op.
import { useStore } from './store';
import { api } from './api';

/** An AI call that failed, carrying the kind reported by the main process. */
export class AiFailure extends Error {
  constructor(
    message: string,
    public kind: string
  ) {
    super(message);
  }
}

/** Failures that will fail every other request too: stop and ask the user to fix them. */
export const BLOCKING = new Set(['nokey', 'auth', 'billing', 'model']);

export const KEYS_URL = 'https://console.anthropic.com/settings/keys';
export const BILLING_URL = 'https://console.anthropic.com/settings/billing';

export function openAiSettings() {
  useStore.getState().set({ alert: null, dialog: 'settings', settingsTab: 'ai' });
}

/** Show the right message box for an AI failure. */
export function showAiFailure(kind: string, message: string, retry?: () => void) {
  const set = useStore.getState().set;
  const close = { label: 'Close' };
  const tryAgain = retry ? [{ label: 'Try again', primary: true, run: retry }] : [];
  switch (kind) {
    case 'nokey':
      return set({ alert: { title: 'Connect to Claude first', message: 'Sketch to Plan uses Claude to read your sketches. Add your Anthropic API key once in Settings and you are ready to go.', actions: [{ label: 'Add API key', primary: true, run: openAiSettings }, { label: 'Get a key', run: () => api.openExternal(KEYS_URL) }, close] } });
    case 'auth':
      return set({ alert: { title: 'API key not accepted', message, actions: [{ label: 'Open Settings', primary: true, run: openAiSettings }, { label: 'Get a new key', run: () => api.openExternal(KEYS_URL) }, close] } });
    case 'billing':
      return set({ alert: { title: 'Out of credits', message, actions: [{ label: 'Add credits', primary: true, run: () => api.openExternal(BILLING_URL) }, close] } });
    case 'model':
      return set({ alert: { title: 'Model not available', message, actions: [{ label: 'Open Settings', primary: true, run: openAiSettings }, close] } });
    case 'cancelled':
      return useStore.getState().toast('Cancelled.', 'info');
    default:
      return set({ alert: { title: 'Could not read the sketch', message, actions: [...tryAgain, close] } });
  }
}

/** Report an unexpected error: log it, tell the user briefly, keep the app running. */
let lastShown = 0;
export function reportUnexpected(where: string, e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  if (/ResizeObserver loop/i.test(msg)) return; // harmless browser notice
  api.log('error', `${where}: ${msg}\n${e instanceof Error ? (e.stack ?? '') : ''}`).catch(() => {});
  const now = Date.now();
  if (now - lastShown < 3000) return; // don't stack up toasts if something repeats
  lastShown = now;
  useStore.getState().toast(`Something went wrong (${msg.slice(0, 140)}). Your work is safe; if it keeps happening, use Help → Open Log Folder and send the log.`, 'error');
}
