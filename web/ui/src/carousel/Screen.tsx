import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WidgetPlacement } from '../sse/types';
import { WidgetHost } from '../widgets/WidgetHost';
import { PaneContext, type PaneContextValue } from './PaneContext';

export interface ScreenProps {
  /** Screen index this pane shows. */
  index: number;
  /** -1 previous, 0 current, 1 next, or null for parked. Sets the pane's position in the track. */
  offset: -1 | 0 | 1 | null;
  placements: readonly WidgetPlacement[];
  /** The layout has loaded. The current pane does not claim hydration before that. */
  ready: boolean;
}

/**
 * Runs `step` in the next idle slot, with a 300 ms timeout so it cannot starve. Falls back to
 * a 16 ms timer where requestIdleCallback is missing. Returns a cancel function.
 *
 * Not gated on `data-animating`: holding the step until an animation ends lands it exactly
 * when the settle commit runs, which brings the long task back (#803 bench, 4 of 5 runs).
 */
export function scheduleIdleStep(step: () => void): () => void {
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
    const id = ric.call(window, run, { timeout: 300 });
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

declare global {
  interface Window {
    __einkReady?: boolean;
  }
}

interface Subscriber {
  index: number;
  getOffset: () => -1 | 0 | 1 | null;
  isReady: () => boolean;
  hasWork: () => boolean;
  step: () => void;
}

/** Delay after `ready` first becomes true before off-screen panes begin idle hydration. */
export const BOOT_SETTLE_MS = 1500;

const subscribers = new Set<Subscriber>();
let cancelPendingStep: (() => void) | null = null;
let bootSettled = false;
let settleTimer: number | null = null;

function findNextCandidate(): Subscriber | null {
  // Prioritize immediate neighbors (-1 or 1) before parked panes (null)
  for (const sub of subscribers) {
    if (!sub.isReady() || !sub.hasWork()) continue;
    const off = sub.getOffset();
    if (off === -1 || off === 1) return sub;
  }
  for (const sub of subscribers) {
    if (!sub.isReady() || !sub.hasWork()) continue;
    if (sub.getOffset() === null) return sub;
  }
  return null;
}

function anySubscriberReady(): boolean {
  for (const sub of subscribers) {
    if (sub.isReady()) return true;
  }
  return false;
}

function runCoordinator(): void {
  if (!bootSettled) {
    if (settleTimer === null && anySubscriberReady()) {
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        bootSettled = true;
        runCoordinator();
      }, BOOT_SETTLE_MS);
    }
    return;
  }

  if (cancelPendingStep !== null) return;

  const candidate = findNextCandidate();
  if (!candidate) return;

  cancelPendingStep = scheduleIdleStep(() => {
    cancelPendingStep = null;
    // Re-evaluate target in case state/offsets changed during the idle wait
    const target = findNextCandidate();
    if (target) {
      target.step();
    } else {
      runCoordinator();
    }
  });
}

/**
 * One screen as a CSS grid. Only the current pane carries `id="grid-canvas"` and the
 * e-ink hydration attributes. Neighbours and parked panes are siblings outside it.
 */
export function Screen({ index, offset, placements, ready }: ScreenProps) {
  const isCurrent = offset === 0;
  const ref = useRef<HTMLDivElement>(null);
  const value: PaneContextValue = { isCurrentPane: isCurrent, paneIndex: index };

  const [hydratedCount, setHydratedCount] = useState<number>(() => (isCurrent ? placements.length : 0));
  const hydratedRef = useRef(hydratedCount);
  const offsetRef = useRef(offset);
  const readyRef = useRef(ready);
  const placementsRef = useRef(placements);

  if (isCurrent && hydratedCount < placements.length) {
    setHydratedCount(placements.length);
  }

  useEffect(() => {
    const sub: Subscriber = {
      index,
      getOffset: () => offsetRef.current,
      isReady: () => readyRef.current,
      hasWork: () => {
        if (offsetRef.current === 0) return false;
        return hydratedRef.current < placementsRef.current.length;
      },
      step: () => {
        if (hydratedRef.current < placementsRef.current.length) {
          hydratedRef.current += 1;
          setHydratedCount(hydratedRef.current);
        }
      },
    };
    subscribers.add(sub);
    runCoordinator();

    return () => {
      subscribers.delete(sub);
      // If the picked subscriber unmounts mid-wait, the callback re-evaluates targets on fire so canceling only when subscribers.size === 0 is safe.
      if (subscribers.size === 0) {
        if (cancelPendingStep !== null) {
          cancelPendingStep();
          cancelPendingStep = null;
        }
        if (settleTimer !== null) {
          window.clearTimeout(settleTimer);
          settleTimer = null;
        }
        bootSettled = false;
      }
    };
  }, [index]);

  useEffect(() => {
    hydratedRef.current = hydratedCount;
    offsetRef.current = offset;
    readyRef.current = ready;
    placementsRef.current = placements;
    runCoordinator();
  }, [offset, ready, placements, hydratedCount]);

  // Layout effects run after the cell children have mounted, so the stamp means every
  // widget of the current pane is in the DOM.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const isHydrated = isCurrent ? ready : (ready && hydratedCount >= placements.length);
    if (isHydrated) {
      el.dataset.paneHydrated = 'true';
    } else {
      delete el.dataset.paneHydrated;
    }
    if (isCurrent && ready) {
      el.dataset.widgetCount = String(placements.length);
      el.dataset.screenHydrated = 'true';
      if (typeof window !== 'undefined') {
        window.__einkReady = true;
      }
    } else {
      delete el.dataset.widgetCount;
      delete el.dataset.screenHydrated;
    }
  }, [isCurrent, ready, placements, hydratedCount]);

  const visibleCount = isCurrent ? placements.length : hydratedCount;
  const visiblePlacements = placements.slice(0, visibleCount);

  return (
    <PaneContext.Provider value={value}>
      <div
        ref={ref}
        className="grid-pane"
        id={isCurrent ? 'grid-canvas' : undefined}
        style={
          offset === null
            ? {
                transform: 'translate3d(200%, 0px, 0px)',
                visibility: 'hidden',
                pointerEvents: 'none',
                contain: 'layout style paint',
                contentVisibility: 'hidden',
              }
            : {
                transform: `translate3d(${offset * 100}%, 0px, 0px)`,
                contain: 'layout style paint',
              }
        }
        aria-hidden={offset === null ? 'true' : undefined}
      >
        {visiblePlacements.map((placement) => (
          <WidgetHost
            key={placement.widget_id}
            id={placement.widget_id}
            origin={placement.origin}
            dimensions={placement.dimensions}
          />
        ))}
      </div>
    </PaneContext.Provider>
  );
}
