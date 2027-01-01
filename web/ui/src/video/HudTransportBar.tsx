import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { Progress } from '@azylman/aerial-ui/progress';
import { Text } from '@azylman/aerial-ui/text';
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
      className={`video-hud-controls video-hud-bottom-bar absolute bottom-8 left-1/2 z-[var(--ae-z-sticky)] w-[calc(100%-64px)] max-w-[960px] -translate-x-1/2${isPlaybackActive ? ' block pointer-events-auto' : ' hidden pointer-events-none'}`}
      id="video-hud-bottom-bar"
      onPointerDown={stopProp}
      onTouchStart={stopProp}
    >
      <Card padding="none">
      <div className="box-border flex w-full flex-row items-center justify-center gap-3 px-5 py-2.5">
      <Button
        type="button"
        variant="secondary"
        size="md"
        touchTarget
        id="video-hud-cc-btn"
        className="video-hud-btn video-hud-cc video-hud-media-btn shrink-0"
        aria-label="Closed Captions"
        title="Closed Captions"
        onClick={onCaptions}
      >
        CC
      </Button>

      <Button
        type="button"
        variant="secondary"
        size="md"
        iconOnly
        touchTarget
        id="video-hud-prev-btn"
        className="video-hud-btn video-hud-prev video-hud-media-btn shrink-0"
        aria-label="Previous Episode"
        title="Previous Episode"
        onClick={onPrevious}
      >
        <HudPrevIcon />
      </Button>

      <Button
        type="button"
        variant="secondary"
        size="md"
        touchTarget
        id="video-hud-rewind-btn"
        className="video-hud-btn video-hud-skip video-hud-media-btn shrink-0"
        aria-label="Rewind 10 Seconds"
        title="Rewind 10 Seconds"
        onClick={onRewind}
      >
        <HudRewindIcon /> 10s
      </Button>

      <div
        className={`video-hud-progress-container box-border min-w-[220px] flex-1 items-center justify-between gap-3.5 px-1.5${hasProgress ? ' flex' : ' hidden'}`}
        id="video-hud-progress-container"
      >
        <Text as="span" size="base" weight="bold" tone="muted" align="center" mono tabular className="video-hud-time video-hud-time-current min-w-11 select-none" id="video-hud-time-current">
          {currentTimeStr}
        </Text>
        <div
          className={`video-hud-progress-track group relative flex h-10 flex-1 cursor-pointer items-center touch-none${isScrubbing ? ' is-scrubbing' : ''}`}
          id="video-hud-progress-track"
          onPointerDown={onTrackPointerDown}
          onPointerMove={onTrackPointerMove}
          onPointerUp={onTrackPointerUp}
          onPointerCancel={onTrackPointerCancel}
        >
          <Progress.Root
            value={progressPercent}
            min={0}
            max={100}
            size="md"
            active={!isScrubbing && isPlaybackActive}
            className="w-full"
          >
            <Progress.Track className="w-full">
              <Progress.Indicator id="video-hud-progress-fill" className="video-hud-progress-fill" />
            </Progress.Track>
          </Progress.Root>
        </div>
        <Text as="span" size="base" weight="bold" tone="muted" align="center" mono tabular className="video-hud-time video-hud-time-total min-w-11 select-none" id="video-hud-time-total">
          {totalTimeStr}
        </Text>
      </div>

      <Button
        type="button"
        variant="secondary"
        size="md"
        touchTarget
        id="video-hud-forward-btn"
        className="video-hud-btn video-hud-skip video-hud-media-btn shrink-0"
        aria-label="Fast Forward 10 Seconds"
        title="Fast Forward 10 Seconds"
        onClick={onFastForward}
      >
        <HudFastForwardIcon /> 10s
      </Button>

      <Button
        type="button"
        variant="secondary"
        size="md"
        iconOnly
        touchTarget
        id="video-hud-next-btn"
        className="video-hud-btn video-hud-next video-hud-media-btn shrink-0"
        aria-label="Next Episode"
        title="Next Episode"
        onClick={onNext}
      >
        <HudNextIcon />
      </Button>
      </div>
      </Card>
    </div>
  );
}
