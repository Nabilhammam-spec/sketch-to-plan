import { createRoot } from 'react-dom/client';
import { App } from './components/App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { reportUnexpected } from './errors';
import { useStore } from './store';
import './styles.css';

// Anything that slips past local handling is logged and reported in plain words, never fatal.
window.addEventListener('error', (e) => reportUnexpected('window', e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => {
  e.preventDefault();
  reportUnexpected('background task', e.reason);
});

// dev builds only: lets the store be inspected from the console
if (import.meta.env.DEV) (window as unknown as { __s2p: typeof useStore }).__s2p = useStore;

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary area="the app">
    <App />
  </ErrorBoundary>
);
