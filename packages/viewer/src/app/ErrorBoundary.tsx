// What the page shows when the viewer cannot: a plain message in place of a blank page. It takes an
// error from reading the report (before React starts) or from rendering it.

import { Component, type ReactNode } from 'react';

type Props = { error: unknown; children: ReactNode };
type State = { error: unknown };

const formatError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The message a reader gets, with the error itself for a bug report. */
const FatalMessage = ({ error }: { error: unknown }) => (
  <div className="noscript" role="alert">
    <p>This report could not be shown.</p>
    <p>
      <code>{formatError(error)}</code>
    </p>
  </div>
);

/** React catches render errors only in a class component. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: this.props.error };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error ?? 'Unknown error' };
  }

  override render() {
    return this.state.error ? <FatalMessage error={this.state.error} /> : this.props.children;
  }
}
