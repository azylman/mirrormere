import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { Icon } from '@azylman/aerial-ui/icon';
import { Slider } from '@azylman/aerial-ui/slider';
import { HudBackIcon, HudHomeIcon, HudMuteIcon, HudUnmuteIcon } from './HudIcons';

export interface HudTopBarProps {
  titleText: string;
  isMedia: boolean;
  volume: number;
  isMuted: boolean;
  onBack: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onHome: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onDismiss: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onVolumeInput: (e: { target: { value: string } }) => void;
  onVolumeCommit: (e?: React.SyntheticEvent | Event) => void;
  onMuteToggle: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

/**
 * Renders the top navigation capsule, stream title, and top-right side rail controls.
 */
export function HudTopBar({
  titleText,
  isMedia,
  volume,
  isMuted,
  onBack,
  onHome,
  onDismiss,
  onVolumeInput,
  onVolumeCommit,
  onMuteToggle,
}: HudTopBarProps) {
  const stopProp = (e: React.PointerEvent | React.TouchEvent): void => {
    e.stopPropagation();
  };

  const resolveNumericValue = (value: number | readonly number[]): number | null => {
    const next: unknown = typeof value === 'number' ? value : value[0];
    return typeof next === 'number' && Number.isFinite(next) ? next : null;
  };

  return (
    <div className="video-hud-header pointer-events-auto flex w-full items-start justify-between">
      {/* Unified horizontal capsule in upper left: Back + Home */}
      <div
        className={`pointer-events-auto absolute top-3 left-3 sm:top-6 sm:left-6 z-[var(--ae-z-sticky)]${isMedia ? ' block' : ' hidden'}`}
        id="video-hud-nav-bar"
        onPointerDown={stopProp}
        onTouchStart={stopProp}
      >
        <Card padding="none">
          <div className="flex flex-row items-center gap-2 p-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              iconOnly
              touchTarget
              id="video-hud-back-btn"
              aria-label="Back"
              title="Back"
              onClick={onBack}
            >
              <HudBackIcon />
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="md"
              iconOnly
              touchTarget
              id="video-hud-home-btn"
              aria-label="Home"
              title="Home"
              onClick={onHome}
            >
              <HudHomeIcon />
            </Button>
          </div>
        </Card>
      </div>

      <div className="pointer-events-auto absolute top-3 left-1/2 z-[var(--ae-z-sticky)] max-w-[calc(100%-12rem)] min-w-0 -translate-x-1/2 sm:top-6 sm:max-w-md">
        <Badge
          tone="neutral"
          id="video-hud-title"
          className="max-w-full overflow-hidden"
        >
          <span className="min-w-0 truncate">{titleText}</span>
        </Badge>
      </div>

      {/* Unified vertical frosted pill in upper right: Dismiss + Volume + Mute */}
      <div
        className="video-hud-side-rail pointer-events-auto absolute top-3 right-3 sm:top-6 sm:right-6 z-[var(--ae-z-sticky)]"
        id="video-hud-side-rail"
        onPointerDown={stopProp}
        onTouchStart={stopProp}
      >
        <Card padding="none">
          <div className="flex flex-col items-center justify-between gap-2 p-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              iconOnly
              touchTarget
              id="video-hud-dismiss-btn"
              aria-label="Dismiss Video"
              title="Dismiss Video"
              onClick={onDismiss}
            >
              <Icon name="x" size={16} />
            </Button>
            <div className={`my-1 flex items-center justify-center transition-opacity ease-out motion-reduce:transition-none [[data-motion=reduced]_&]:transition-none${isMuted ? ' opacity-40' : ''}`}>
              <Slider.Root
                id="video-hud-volume-slider"
                size="md"
                touchTarget
                orientation="vertical"
                min={0}
                max={100}
                value={volume}
                onValueChange={(v) => {
                  const next = resolveNumericValue(v);
                  if (next !== null) onVolumeInput({ target: { value: String(next) } });
                }}
                onValueCommitted={(v) => {
                  const next = resolveNumericValue(v);
                  if (next !== null) {
                    const event = new Event('change');
                    Object.defineProperty(event, 'target', { value: { value: String(next) } });
                    onVolumeCommit(event);
                  }
                }}
                data-prevent-screen-swipe=""
              >
                <Slider.Control>
                  <Slider.Track>
                    <Slider.Indicator />
                    <Slider.Thumb aria-label="Master Volume" />
                  </Slider.Track>
                </Slider.Control>
              </Slider.Root>
            </div>
            <Button
              type="button"
              variant={isMuted ? 'ghost' : 'secondary'}
              size="md"
              iconOnly
              touchTarget
              id="video-hud-mute-btn"
              aria-label={isMuted ? 'Unmute' : 'Mute'}
              aria-pressed={isMuted}
              title={isMuted ? 'Unmute' : 'Mute'}
              onClick={onMuteToggle}
            >
              <span
                className="pointer-events-none inline-flex items-center justify-center"
                id="video-hud-mute-icon"
                data-icon={isMuted ? 'muted' : 'unmuted'}
              >
                {isMuted ? <HudMuteIcon /> : <HudUnmuteIcon />}
              </span>
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
