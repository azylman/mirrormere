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
      className={`video-hud-controls video-hud-bottom-bar absolute inset-x-3 bottom-3 sm:inset-x-8 sm:bottom-8 z-[var(--ae-z-sticky)] mx-auto max-w-5xl${isPlaybackActive ? ' block pointer-events-auto' : ' hidden pointer-events-none'}`}
      id="video-hud-bottom-bar"
      onPointerDown={stopProp}
      onTouchStart={stopProp}
    >
      <Toolbar.Root
        aria-label="Video playback controls"
        className="w-full flex-wrap justify-center gap-2 sm:flex-nowrap sm:gap-3"
      >
        <Toolbar.Button
          type="button"
          id="video-hud-cc-btn"
          aria-label="Closed Captions"
          title="Closed Captions"
          onClick={onCaptions}
          render={({ className: _cls, ...props }) => <Button {...props} className="shrink-0" variant="secondary" size="md" touchTarget />}
        >
          CC
        </Toolbar.Button>

        <Toolbar.Button
          type="button"
          id="video-hud-prev-btn"
          aria-label="Previous Episode"
          title="Previous Episode"
          onClick={onPrevious}
          render={({ className: _cls, ...props }) => <Button {...props} className="shrink-0" variant="secondary" size="md" iconOnly touchTarget />}
        >
          <HudPrevIcon />
        </Toolbar.Button>

        <Toolbar.Button
          type="button"
          id="video-hud-rewind-btn"
          aria-label="Rewind 10 Seconds"
          title="Rewind 10 Seconds"
          onClick={onRewind}
          render={({ className: _cls, ...props }) => <Button {...props} className="shrink-0" variant="secondary" size="md" touchTarget />}
        >
          <HudRewindIcon /> 10s
        </Toolbar.Button>

        <div
          className={`min-w-0 basis-full sm:basis-auto sm:min-w-56 flex-1 items-center justify-between gap-3 px-2${hasProgress ? ' flex' : ' hidden'}`}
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
            className="min-w-11 shrink-0"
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
            className="min-w-11 shrink-0"
          >
            {totalTimeStr}
          </Text>
        </div>

        <Toolbar.Button
          type="button"
          id="video-hud-forward-btn"
          aria-label="Fast Forward 10 Seconds"
          title="Fast Forward 10 Seconds"
          onClick={onFastForward}
          render={({ className: _cls, ...props }) => <Button {...props} className="shrink-0" variant="secondary" size="md" touchTarget />}
        >
          <HudFastForwardIcon /> 10s
        </Toolbar.Button>

        <Toolbar.Button
          type="button"
          id="video-hud-next-btn"
          aria-label="Next Episode"
          title="Next Episode"
          onClick={onNext}
          render={({ className: _cls, ...props }) => <Button {...props} className="shrink-0" variant="secondary" size="md" iconOnly touchTarget />}
        >
          <HudNextIcon />
        </Toolbar.Button>
      </Toolbar.Root>
    </div>
  );
}
