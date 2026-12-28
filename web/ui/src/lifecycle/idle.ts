/**
 * Runs `step` in the next idle slot, with a bounded timeout (default 300 ms) so it cannot starve.
 * Falls back to a 16 ms timer where requestIdleCallback is missing. Returns a cancel function.
 *
 * Not gated on `data-animating`: holding the step until an animation ends lands it exactly
 * when the settle commit runs, which brings the long task back (#803 bench, 4 of 5 runs).
 */
export function scheduleIdleStep(step: () => void, timeoutMs = 300): () => void {
  let cancelled = false;
  const run = () => {
    if (!cancelled) step();
  };
  // Both functions are read once, so the cancel matches the scheduler that queued the step.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- invoked below via .call(window)
  const ric = window.requestIdleCallback;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- invoked below via .call(window)
  const cic = window.cancelIdleCallback;
  if (typeof ric === 'function' && typeof cic === 'function') {
    const id = ric.call(window, run, { timeout: timeoutMs });
    return () => {
      cancelled = true;
      cic.call(window, id);
    };
  }
  const id = window.setTimeout(run, 16);
  return () => {
    cancelled = true;
    window.clearTimeout(id);
  };
}
