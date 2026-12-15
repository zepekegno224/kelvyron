// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { tr } from '../../i18n';

interface Props {
  children: ReactNode;
  /** What failed, for the panel title (for example "Control center"): English (translated here with tr()) or already translated. */
  label?: string;
  /** When this value changes the boundary resets (for example the current URL). */
  resetKey?: string;
}
interface State { error: Error | null }

/**
 * Catches a render error in its subtree and shows an in-page panel with a retry, so one broken
 * view does not take the whole application down to the router error page.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', this.props.label ?? 'view', error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  retry = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" data-testid="error-boundary" className="m-4 max-w-2xl rounded-lg border border-border-strong bg-surface p-4 text-text">
        <h2 className="text-[15px] font-semibold">{tr('{label} could not be displayed', { label: this.props.label != null ? tr(this.props.label) : tr('This view') })}</h2>
        <p className="mt-1 text-[13px] text-muted">{tr('Something went wrong while drawing it. The rest of the application still works.')}</p>
        <p className="mt-2 break-words font-mono text-xs text-faint">{error.message}</p>
        <button type="button" onClick={this.retry} className="mt-3 rounded-md border border-border-strong px-3 py-1.5 text-[13px] font-medium hover:bg-surface-2">{tr('Try again')}</button>
      </div>
    );
  }
}

/** Error boundary that resets when the URL (path, query or hash) changes. */
export function RouteErrorBoundary({ children, label }: { children: ReactNode; label?: string }) {
  const { pathname, search, hash } = useLocation();
  return <ErrorBoundary label={label} resetKey={`${pathname}${search}${hash}`}>{children}</ErrorBoundary>;
}
