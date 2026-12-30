import { memo, useEffect, useState } from 'react';
import { useIsCurrentPane } from '../../carousel/PaneContext';
import { useDocumentVisible } from '../../lifecycle/visibility';

export interface CastProgressBarProps {
  state: string;
  mediaDuration?: number | undefined;
  mediaPosition?: number | undefined;
  mediaPositionUpdatedAt?: string | undefined;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function formatSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const paddedSec = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${paddedSec}`;
  }
  return `${minutes}:${paddedSec}`;
}

function parseTimestampMs(iso: string | undefined): number | null {
  if (iso === undefined) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Leaf component owning the 1Hz playback progress timer so parent widget and
 * sibling cards never re-render on playback ticks.
 */
export const CastProgressBar = memo(function CastProgressBar({
  state,
  mediaDuration,
  mediaPosition,
  mediaPositionUpdatedAt,
}: CastProgressBarProps) {
  const isVisible = useDocumentVisible();
  const isCurrentPane = useIsCurrentPane();
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const hasDuration = mediaDuration !== undefined && Number.isFinite(mediaDuration) && mediaDuration > 0;
  const updatedAtMs = parseTimestampMs(mediaPositionUpdatedAt);
  const shouldTick = isVisible && isCurrentPane && state === 'playing' && hasDuration && updatedAtMs !== null;

  useEffect(() => {
    if (!shouldTick) return;
    const syncTimerId = window.setTimeout(() => {
      setNowMs(Date.now());
    }, 0);
    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.body.dataset.animating === '1') {
        return;
      }
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearTimeout(syncTimerId);
      window.clearInterval(intervalId);
    };
  }, [shouldTick]);

  if (!hasDuration) return null;

  const basePosition = mediaPosition !== undefined && Number.isFinite(mediaPosition) ? mediaPosition : 0;
  const deltaSeconds = state === 'playing' && updatedAtMs !== null ? Math.max(0, (nowMs - updatedAtMs) / 1000) : 0;
  const elapsed = clamp(basePosition + deltaSeconds, 0, mediaDuration);
  const ratio = clamp(elapsed / mediaDuration, 0, 1);

  return (
    <div className="cast-progress mt-1.5 flex min-w-0 flex-col gap-1">
      <div
        className="cast-progress-track relative h-[5px] w-full overflow-hidden rounded-full bg-ink/16 dark:bg-white/20"
        role="progressbar"
        aria-label="Playback progress"
        aria-valuemin={0}
        aria-valuemax={Math.round(mediaDuration)}
        aria-valuenow={Math.round(elapsed)}
      >
        <div
          className="cast-progress-fill h-full w-full origin-left rounded-full bg-accent transition-[transform] duration-250 ease-linear motion-reduce:transition-none"
          style={{ transform: `scaleX(${ratio})` }}
        />
      </div>
      <div className="cast-progress-times flex justify-between text-[0.72rem] font-semibold text-ink-muted">
        <span className="cast-progress-time tabular-nums">{formatSeconds(elapsed)}</span>
        <span className="cast-progress-time tabular-nums">{formatSeconds(mediaDuration)}</span>
      </div>
    </div>
  );
});
