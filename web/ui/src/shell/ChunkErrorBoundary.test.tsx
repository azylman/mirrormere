import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChunkErrorBoundary } from './ChunkErrorBoundary';

function Boom({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error('chunk failed');
  }
  return <div data-testid="ok">loaded</div>;
}

describe('ChunkErrorBoundary', () => {
  it('renders children when no error occurs', () => {
    const { getByTestId } = render(
      <ChunkErrorBoundary label="test" fallback={<div data-testid="fb">fallback</div>}>
        <Boom shouldThrow={false} />
      </ChunkErrorBoundary>,
    );
    expect(getByTestId('ok').textContent).toBe('loaded');
  });

  it('catches render errors, logs a warning, calls onError, renders fallback, and resets when resetKey changes', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onError = vi.fn();

    const { queryByTestId, getByTestId, rerender } = render(
      <ChunkErrorBoundary
        label="widget:demo"
        fallback={<div data-testid="fb">fallback</div>}
        resetKey="demo"
        onError={onError}
      >
        <Boom shouldThrow={true} />
      </ChunkErrorBoundary>,
    );

    expect(getByTestId('fb').textContent).toBe('fallback');
    expect(queryByTestId('ok')).toBeNull();
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    expect(warnSpy).toHaveBeenCalledWith(
      '[mirrormere] lazy chunk "widget:demo" failed to load:',
      expect.any(Error),
    );

    rerender(
      <ChunkErrorBoundary label="widget:demo" fallback={<div data-testid="fb">fallback</div>} resetKey="other">
        <Boom shouldThrow={false} />
      </ChunkErrorBoundary>,
    );

    expect(getByTestId('ok').textContent).toBe('loaded');
    expect(queryByTestId('fb')).toBeNull();
    expect(consoleErrorSpy).toHaveBeenCalled();
  });
});
