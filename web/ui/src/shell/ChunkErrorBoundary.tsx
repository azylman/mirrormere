import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ChunkErrorBoundaryProps {
  /** Label included in the warning log when a lazy chunk fails to load. */
  label: string;
  /** Fallback UI rendered after a chunk load or render error. */
  fallback: ReactNode;
  /** Changing this value clears the error state so a new lazy component can mount. */
  resetKey?: string | number | boolean | undefined;
  /** Optional callback invoked when an error is caught so callers can clear open state and schedule a retry. */
  onError?: ((error: Error) => void) | undefined;
  children: ReactNode;
}

interface ChunkErrorBoundaryState {
  hasError: boolean;
}

/**
 * Isolates lazy chunk fetch or render failures so a transient network blip, server restart,
 * or stale hashed asset degrades only the affected widget or modal instead of unmounting the app.
 */
export class ChunkErrorBoundary extends Component<ChunkErrorBoundaryProps, ChunkErrorBoundaryState> {
  override state: ChunkErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ChunkErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    console.warn(`[mirrormere] lazy chunk "${this.props.label}" failed to load:`, error);
    this.props.onError?.(error);
  }

  override componentDidUpdate(prevProps: ChunkErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}
