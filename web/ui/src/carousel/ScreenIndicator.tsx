import { useRef, type PointerEvent as ReactPointerEvent } from 'react';

/** Horizontal movement that counts as a pill swipe: at least 40 px, with a 1.2:1 horizontal-to-vertical ratio. */
const PILL_SWIPE_PX = 40;
const PILL_SWIPE_RATIO = 1.2;

export interface ScreenIndicatorProps {
  total: number;
  active: number;
  /** Hidden while the carousel is paused. */
  hidden: boolean;
  pinned?: boolean;
  onSelect: (index: number) => void;
  onSwipe: (direction: 'next' | 'prev') => void;
  onTogglePin?: () => void;
}

/**
 * Dots plus a pill swipe. Keyed by dot index, so a change of the active screen only
 * toggles classes; the DOM is rebuilt only when the count changes.
 */
export function ScreenIndicator({
  total,
  active,
  hidden,
  pinned = false,
  onSelect,
  onSwipe,
  onTogglePin,
}: ScreenIndicatorProps) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const visible = total > 1 && !hidden;

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    start.current = { x: event.clientX, y: event.clientY };
    // Keeps pointerup on the pill when the finger is released outside it. Not on a dot: capture
    // retargets the click to the pill, so the dot's onClick would never fire (Chromium).
    if (!(event.target instanceof Element && event.target.closest('button'))) {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- jsdom does not implement pointer capture
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = start.current;
    start.current = null;
    if (!origin) return;
    const dx = event.clientX - origin.x;
    const dy = event.clientY - origin.y;
    if (Math.abs(dx) > PILL_SWIPE_PX && Math.abs(dx) > Math.abs(dy) * PILL_SWIPE_RATIO) {
      onSwipe(dx < 0 ? 'next' : 'prev');
    }
  };

  const onPointerCancel = () => {
    start.current = null;
  };

  const dots = Array.from({ length: visible ? total : 0 }, (_, i) => i);
  return (
    <div
      id="screen-indicator"
      className={hidden ? 'screen-indicator paused z-20 mt-2 mb-0 hidden h-4 items-center justify-center gap-1.5 self-center border-none bg-transparent p-0 shadow-none touch-none select-none [contain:layout] transition-opacity duration-[250ms] ease-out motion-reduce:transition-none' : 'screen-indicator z-20 mt-2 mb-0 inline-flex h-4 items-center justify-center gap-1.5 self-center border-none bg-transparent p-0 shadow-none touch-none select-none [contain:layout] transition-opacity duration-[250ms] ease-out motion-reduce:transition-none'}
      style={{ display: visible ? 'inline-flex' : 'none' }}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      {dots.map((i) => (
        <button
          key={i}
          type="button"
          className={i === active ? 'screen-indicator-dot screen-dot active group relative m-0 inline-flex h-full min-h-0 min-w-9 cursor-pointer items-center justify-center border-none bg-transparent p-0 touch-manipulation before:absolute before:-top-2 before:right-0 before:-bottom-2 before:left-0 before:content-[\'\']' : 'screen-indicator-dot screen-dot group relative m-0 inline-flex h-full min-h-0 min-w-9 cursor-pointer items-center justify-center border-none bg-transparent p-0 touch-manipulation before:absolute before:-top-2 before:right-0 before:-bottom-2 before:left-0 before:content-[\'\']'}
          aria-label={`Screen ${i + 1} of ${total}`}
          aria-current={i === active ? 'step' : 'false'}
          data-screen-index={i}
          onClick={() => { onSelect(i); }}
        >
          <span
            className={`screen-indicator-pill pointer-events-none relative block h-2 w-[26px] shrink-0 will-change-[transform,opacity] transition-[transform,opacity] duration-[250ms] ease-[cubic-bezier(0.25,1,0.5,1)] before:absolute before:top-0 before:left-[9px] before:size-2 before:rounded-full before:content-[''] before:transition-transform before:duration-[250ms] before:ease-[cubic-bezier(0.25,1,0.5,1)] after:absolute after:top-0 after:left-[9px] after:size-2 after:rounded-full after:content-[''] after:transition-transform after:duration-[250ms] after:ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none motion-reduce:before:transition-none motion-reduce:after:transition-none${i === active ? ' opacity-100 before:[transform:translateX(-9px)] before:bg-accent after:[transform:translateX(9px)] after:bg-accent group-hover:scale-105' : ' opacity-40 before:bg-ink-muted after:bg-ink-muted group-hover:scale-[1.15] group-hover:opacity-75'}`}
            aria-hidden="true"
          >
            <span className={`screen-indicator-pill-body absolute top-0 left-1 h-2 w-[18px] will-change-transform transition-transform duration-[250ms] ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none${i === active ? ' scale-x-100 bg-accent' : ' scale-x-0 bg-ink-muted'}`} />
          </span>
        </button>
      ))}
      {visible && onTogglePin ? (
        <button
          type="button"
          className={pinned ? 'screen-indicator-pin active relative m-0 inline-flex h-full min-h-0 min-w-9 cursor-pointer items-center justify-center border-none bg-transparent p-0 text-accent opacity-100 touch-manipulation before:absolute before:-top-2 before:right-0 before:-bottom-2 before:left-0 before:content-[\'\'] transition-[opacity,color,filter] duration-[250ms] ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none' : 'screen-indicator-pin relative m-0 inline-flex h-full min-h-0 min-w-9 cursor-pointer items-center justify-center border-none bg-transparent p-0 text-ink-muted opacity-60 touch-manipulation before:absolute before:-top-2 before:right-0 before:-bottom-2 before:left-0 before:content-[\'\'] transition-[opacity,color,filter] duration-[250ms] ease-[cubic-bezier(0.25,1,0.5,1)] hover:opacity-85 motion-reduce:transition-none'}
          aria-label={pinned ? 'Unpin screen rotation' : 'Pin current screen'}
          aria-pressed={pinned}
          data-pinned={pinned ? 'true' : 'false'}
          onClick={onTogglePin}
        >
          <PinLockIcon
            shackle={pinned ? 'M7 11V7a5 5 0 0 1 10 0v4' : 'M7 11V7a5 5 0 0 1 9.9-1'}
          />
        </button>
      ) : null}
    </div>
  );
}

function PinLockIcon({ shackle }: { shackle: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d={shackle} />
    </svg>
  );
}
