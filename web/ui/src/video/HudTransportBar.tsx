import { Button } from '@azylman/aerial-ui/button';
import { Slider } from '@azylman/aerial-ui/slider';
import { Text } from '@azylman/aerial-ui/text';
import { Toolbar } from '@azylman/aerial-ui/toolbar';
import { HudFastForwardIcon, HudNextIcon, HudPrevIcon, HudRewindIcon } from './HudIcons';

export interface HudTransportBarProps {
  isPlaybackActive: boolean;
  hasProgress: boolean;
  isScrubbing: boolean;
  currentPosition: number;
  duration: number;
  currentTimeStr: string;
  totalTimeStr: string;
  onCaptions: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onPrevious: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onRewind: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onFastForward: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onNext: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onSeekPosition: (positionSeconds: number) => void;
  onSeekCommit: (positionSeconds: number) => void;
  onSeekCancel: () => void;
}

/**
 * Renders the bottom transport controls, seek buttons, and scrubbable Slider bar.
 */
export function HudTransportBar({
  isPlaybackActive,
  hasProgress,
  isScrubbing,
  currentPosition,
  duration,
  currentTimeStr,
  totalTimeStr,
  onCaptions,
  onPrevious,
  onRewind,
  onFastForward,
  onNext,
  onSeekPosition,
  onSeekCommit,
  onSeekCancel,
}: HudTransportBarProps) {
  const stopProp = (e: React.PointerEvent | React.TouchEvent): void => {
    e.stopPropagation();
  };

  const resolveNumericValue = (value: number | readonly number[]): number | null => {
    const next: unknown = typeof value === 'number' ? value : value[0];
    return typeof next === 'number' && Number.isFinite(next) ? next : null;
  };

  return (
    <div
      className={`video-hud-controls video-hud-bottom-bar absolute inset-x-8 bottom-8 z-[var(--ae-z-sticky)] mx-auto max-w-5xl${isPlaybackActive ? ' block pointer-events-auto' : ' hidden pointer-events-none'}`}
      id="video-hud-bottom-bar"
      onPointerDown={stopProp}
      onTouchStart={stopProp}
    >
      <Toolbar.Root
        aria-label="Video playback controls"
        className="w-full justify-center gap-3"
      >
        <Button
          type="button"
          variant="secondary"
          size="md"
          touchTarget
          id="video-hud-cc-btn"
          className="shrink-0"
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
          className="shrink-0"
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
          className="shrink-0"
          aria-label="Rewind 10 Seconds"
          title="Rewind 10 Seconds"
          onClick={onRewind}
        >
          <HudRewindIcon /> 10s
        </Button>

        <div
          className={`min-w-56 flex-1 items-center justify-between gap-3 px-2${hasProgress ? ' flex' : ' hidden'}`}
          id="video-hud-progress-container"
        >
          <Text
            as="span"
            size="base"
            weight="bold"
            tone="muted"
            align="center"
            mono
            tabular
            id="video-hud-time-current"
            className="min-w-11"
          >
            {currentTimeStr}
          </Text>
          <div
            className={`flex min-w-0 flex-1 items-center${isScrubbing ? ' is-scrubbing' : ''}`}
            id="video-hud-progress-track"
            data-scrubbing={isScrubbing ? 'true' : undefined}
          >
            <Slider.Root
              value={currentPosition}
              min={0}
              max={Math.max(1, duration)}
              step={1}
              largeStep={10}
              size="md"
              touchTarget
              data-prevent-screen-swipe=""
              onValueChange={(value) => {
                const next = resolveNumericValue(value);
                if (next !== null) onSeekPosition(next);
              }}
              onValueCommitted={(value) => {
                const next = resolveNumericValue(value);
                if (next !== null) onSeekCommit(next);
              }}
              onPointerCancel={onSeekCancel}
            >
              <Slider.Control>
                <Slider.Track>
                  <Slider.Indicator id="video-hud-progress-fill" />
                  <Slider.Thumb aria-label="Playback position" />
                </Slider.Track>
              </Slider.Control>
            </Slider.Root>
          </div>
          <Text
            as="span"
            size="base"
            weight="bold"
            tone="muted"
            align="center"
            mono
            tabular
            id="video-hud-time-total"
            className="min-w-11"
          >
            {totalTimeStr}
          </Text>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="md"
          touchTarget
          id="video-hud-forward-btn"
          className="shrink-0"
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
          className="shrink-0"
          aria-label="Next Episode"
          title="Next Episode"
          onClick={onNext}
        >
          <HudNextIcon />
        </Button>
      </Toolbar.Root>
    </div>
  );
}
