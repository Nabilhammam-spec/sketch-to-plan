// Catches a crash in one part of the window so the rest keeps working and no work is lost.
import { Component, type ReactNode } from 'react';
import { useStore } from '../store';
import { api } from '../api';
import { saveCmd } from '../actions';

interface Props {
  area: string;
  children: ReactNode;
  /** compact: for dialogs, show a small message with a Close button */
  onClose?: () => void;
}
interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    api.log('error', `[${this.props.area}] ${error.message}\n${error.stack ?? ''}\n${info.componentStack ?? ''}`).catch(() => {});
  }

  reset = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const st = useStore.getState();
    return (
      <div className="crash-wrap" style={{ display: 'flex', flex: 1, padding: 30 }}>
        <div className="crash">
          <h2>Something went wrong in {this.props.area}</h2>
          <p>Your drawings are safe — nothing has been lost. This part of the window hit a problem it could not handle.</p>
          <p className="muted small">If it was caused by your last change, undoing it usually fixes it.</p>
          <div className="btnrow">
            <button className="primary" onClick={this.reset}>
              Try again
            </button>
            {st.past.length > 0 && (
              <button
                onClick={() => {
                  useStore.getState().undo();
                  this.reset();
                }}>
                Undo last change
              </button>
            )}
            <button onClick={() => saveCmd(true)}>Save a copy…</button>
            {this.props.onClose && (
              <button
                className="ghost"
                onClick={() => {
                  this.reset();
                  this.props.onClose!();
                }}>
                Close
              </button>
            )}
            <button className="ghost" onClick={() => api.openLogs()}>
              Open log folder
            </button>
          </div>
          <details>
            <summary className="small muted">Technical details</summary>
            <pre>{error.message}</pre>
          </details>
        </div>
      </div>
    );
  }
}
