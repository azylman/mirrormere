import { IconButton } from '@azylman/aerial-ui/icon-button';
import { HudFastForwardIcon, HudNextIcon, HudPrevIcon, HudRewindIcon } from './HudIcons';

export interface HudTransportBarProps {
  isPlaybackActive: boolean;
  hasProgress: boolean;
  isScrubbing: boolean;
  currentTimeStr: string;
  totalTimeStr: string;
  progressPercent: number;
  onCaptions: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onPrevious: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onRewind: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onFastForward: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onNext: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onTrackPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onTrackPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onTrackPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
  onTrackPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => void;
}

/**
 * Renders the bottom transport controls, seek buttons, and progress scrub bar.
 */
export function HudTransportBar({
  isPlaybackActive,
  hasProgress,
  isScrubbing,
  currentTimeStr,
  totalTimeStr,
  progressPercent,
  onCaptions,
  onPrevious,
  onRewind,
  onFastForward,
  onNext,
  onTrackPointerDown,
  onTrackPointerMove,
  onTrackPointerUp,
  onTrackPointerCancel,
}: HudTransportBarProps) {
  const stopProp = (e: React.PointerEvent | React.TouchEvent): void => {
    e.stopPropagation();
  };

  return (
    <div
      className="video-hud-controls video-hud-bottom-bar pointer-events-auto absolute bottom-8 left-1/2 z-[85] box-border flex w-[calc(100%-64px)] max-w-[960px] [transform:translateX(-50%)] flex-row items-center justify-center gap-3 rounded-full border-[1.5px] border-border bg-surface/95 px-5 py-2.5 shadow-glass"
      id="video-hud-bottom-bar"
      style={{
        display: isPlaybackActive ? '' : 'none',
        pointerEvents: isPlaybackActive ? undefined : 'none',
      }}
      onPointerDown={stopProp}
      onTouchStart={stopProp}
    >
      <IconButton
        variant="ghost"
        id="video-hud-cc-btn"
        className="video-hud-btn video-hud-cc video-hud-media-btn inline-flex h-12 min-h-12 min-w-12 shrink-0 items-center justify-center rounded-full border-[1.5px] border-border bg-surface-elevated px-4 text-[0.95rem] font-extrabold tracking-[0.5px] text-ink touch-manipulation select-none transition-[transform,background-color,border-color,color] duration-150 ease-out hover:border-accent hover:bg-surface active:scale-[0.94] motion-reduce:transition-none"
        aria-label="Closed Captions"
        title="Closed Captions"
        onClick={onCaptions}
      >
        CC
      </IconButton>

      <IconButton
        variant="ghost"
        id="video-hud-prev-btn"
        className="video-hud-btn video-hud-prev video-hud-media-btn inline-flex size-12 min-h-12 min-w-12 shrink-0 items-center justify-center rounded-full border-[1.5px] border-border bg-surface-elevated p-0 text-[1.1rem] font-extrabold text-danger touch-manipulation select-none transition-[transform,background-color,border-color,color] duration-150 ease-out hover:border-accent hover:bg-surface active:scale-[0.94] dark:text-accent motion-reduce:transition-none"
        aria-label="Previous Episode"
        title="Previous Episode"
        onClick={onPrevious}
      >
        <HudPrevIcon />
      </IconButton>

      <IconButton
        variant="ghost"
        id="video-hud-rewind-btn"
        className="video-hud-btn video-hud-skip video-hud-media-btn inline-flex h-12 min-h-12 min-w-12 shrink-0 items-center justify-center gap-1 rounded-full border-[1.5px] border-border bg-surface-elevated px-4 text-[0.85rem] font-extrabold text-danger touch-manipulation select-none transition-[transform,background-color,border-color,color] duration-150 ease-out hover:border-accent hover:bg-surface active:scale-[0.94] dark:text-accent motion-reduce:transition-none"
        aria-label="Rewind 10 Seconds"
        title="Rewind 10 Seconds"
        onClick={onRewind}
      >
        <HudRewindIcon /> 10s
      </IconButton>

      <div
        className="video-hud-progress-container box-border flex min-w-[220px] flex-1 items-center justify-between gap-3.5 px-1.5"
        id="video-hud-progress-container"
        style={{ display: hasProgress ? '' : 'none' }}
      >
        <span className="video-hud-time video-hud-time-current min-w-11 text-center font-mono text-[0.95rem] font-bold text-ink-muted tabular-nums select-none" id="video-hud-time-current">
          {currentTimeStr}
        </span>
        <div
          className={`video-hud-progress-track group relative -my-[18px] h-2.5 flex-1 cursor-pointer rounded-[5px] bg-ink/15 bg-clip-content py-[18px] touch-none before:absolute before:-inset-y-[18px] before:inset-x-0 before:cursor-pointer before:content-[''] hover:bg-ink/25 dark:bg-accent/20 dark:hover:bg-accent/35${isScrubbing ? ' is-scrubbing bg-ink/25 dark:bg-accent/35' : ''}`}
          id="video-hud-progress-track"
          onPointerDown={onTrackPointerDown}
          onPointerMove={onTrackPointerMove}
          onPointerUp={onTrackPointerUp}
          onPointerCancel={onTrackPointerCancel}
        >
          <div
            className={`video-hud-progress-fill relative h-full w-0 rounded-[5px] bg-danger dark:bg-accent ${isScrubbing ? 'transition-none' : 'transition-[width] duration-[250ms] ease-linear motion-reduce:transition-none'}`}
            id="video-hud-progress-fill"
            style={{ width: `${progressPercent.toFixed(1)}%` }}
          >
            <div className={`video-hud-progress-thumb pointer-events-none absolute top-1/2 -right-2.5 size-5 [transform:translateY(-50%)] rounded-full bg-surface shadow-glass-sm transition-transform duration-150 ease-out group-hover:scale-100 motion-reduce:transition-none${isScrubbing ? ' scale-100' : ' scale-0'}`} id="video-hud-progress-thumb" />
          </div>
        </div>
        <span className="video-hud-time video-hud-time-total min-w-11 text-center font-mono text-[0.95rem] font-bold text-ink-muted tabular-nums select-none" id="video-hud-time-total">
          {totalTimeStr}
        </span>
      </div>

      <IconButton
        variant="ghost"
        id="video-hud-forward-btn"
        className="video-hud-btn video-hud-skip video-hud-media-btn inline-flex h-12 min-h-12 min-w-12 shrink-0 items-center justify-center gap-1 rounded-full border-[1.5px] border-border bg-surface-elevated px-4 text-[0.85rem] font-extrabold text-danger touch-manipulation select-none transition-[transform,background-color,border-color,color] duration-150 ease-out hover:border-accent hover:bg-surface active:scale-[0.94] dark:text-accent motion-reduce:transition-none"
        aria-label="Fast Forward 10 Seconds"
        title="Fast Forward 10 Seconds"
        onClick={onFastForward}
      >
        <HudFastForwardIcon /> 10s
      </IconButton>

      <IconButton
        variant="ghost"
        id="video-hud-next-btn"
        className="video-hud-btn video-hud-next video-hud-media-btn inline-flex size-12 min-h-12 min-w-12 shrink-0 items-center justify-center rounded-full border-[1.5px] border-border bg-surface-elevated p-0 text-[1.1rem] font-extrabold text-danger touch-manipulation select-none transition-[transform,background-color,border-color,color] duration-150 ease-out hover:border-accent hover:bg-surface active:scale-[0.94] dark:text-accent motion-reduce:transition-none"
        aria-label="Next Episode"
        title="Next Episode"
        onClick={onNext}
      >
        <HudNextIcon />
      </IconButton>
    </div>
  );
}
