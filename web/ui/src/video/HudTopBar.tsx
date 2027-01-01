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

  return (
    <div className="video-hud-header pointer-events-auto flex w-full items-start justify-between">
      {/* Unified horizontal capsule in upper left: Back + Home */}
      <div
        className={`pointer-events-auto absolute top-6 left-6 z-[var(--ae-z-sticky)]${isMedia ? ' block' : ' hidden'}`}
        id="video-hud-nav-bar"
        onPointerDown={stopProp}
        onTouchStart={stopProp}
      >
        <Card padding="none" className="video-hud-capsule-top-left video-hud-nav-bar">
          <div className="box-border flex flex-row items-center gap-2 p-1.5">
            <Button
              type="button"
              variant="secondary"
              size="md"
              iconOnly
              touchTarget
              id="video-hud-back-btn"
              className="video-hud-btn video-hud-nav-btn"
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
              className="video-hud-btn video-hud-nav-btn"
              aria-label="Home"
              title="Home"
              onClick={onHome}
            >
              <HudHomeIcon />
            </Button>
          </div>
        </Card>
      </div>

      <div className="pointer-events-none absolute top-6 left-1/2 z-[var(--ae-z-sticky)] -translate-x-1/2">
        <Badge
          tone="neutral"
          id="video-hud-title"
          className="video-hud-title pointer-events-auto box-border max-w-[50vw] justify-center overflow-hidden"
        >
          <span className="overflow-hidden text-ellipsis whitespace-nowrap">{titleText}</span>
        </Badge>
      </div>

      {/* Unified vertical frosted pill in upper right: Dismiss + Volume + Mute */}
      <div
        className="pointer-events-auto absolute top-6 right-6 z-[var(--ae-z-sticky)]"
        id="video-hud-side-rail"
        onPointerDown={stopProp}
        onTouchStart={stopProp}
      >
        <Card padding="none" className="video-hud-capsule-top-right video-hud-side-rail">
          <div className="box-border flex h-[270px] w-[54px] flex-col items-center justify-between p-1.5">
            <Button
              type="button"
              variant="secondary"
              size="md"
              iconOnly
              touchTarget
              id="video-hud-dismiss-btn"
              className="video-hud-btn video-hud-dismiss"
              aria-label="Dismiss Video"
              title="Dismiss Video"
              onClick={onDismiss}
            >
              <Icon name="x" size={16} />
            </Button>
            <div className={`video-hud-volume-container my-1.5 box-border flex h-[110px] w-8 items-center justify-center py-1 transition-opacity ease-out motion-reduce:transition-none${isMuted ? ' opacity-40' : ''}`}>
              <div className="flex h-full w-7 justify-center">
                <Slider.Root
                  id="video-hud-volume-slider"
                  className={`video-hud-volume-slider relative m-0 flex h-full justify-center touch-none${isMuted ? ' muted' : ''}`}
                  size="md"
                  touchTarget
                  orientation="vertical"
                  min={0}
                  max={100}
                  value={volume}
                  onValueChange={(v) => {
                    onVolumeInput({ target: { value: String(v) } });
                  }}
                  onPointerUp={onVolumeCommit}
                  onTouchEnd={onVolumeCommit}
                  onPointerCancel={onVolumeCommit}
                  data-prevent-screen-swipe=""
                >
                  <Slider.Control>
                    <Slider.Track className="video-hud-volume-track relative">
                      <Slider.Indicator className="video-hud-volume-indicator" />
                      <Slider.Thumb className="video-hud-volume-thumb" aria-label="Master Volume" />
                    </Slider.Track>
                  </Slider.Control>
                </Slider.Root>
              </div>
            </div>
            <Button
              type="button"
              variant={isMuted ? 'ghost' : 'secondary'}
              size="md"
              iconOnly
              touchTarget
              id="video-hud-mute-btn"
              className={`video-hud-btn video-hud-mute${isMuted ? ' muted' : ''}`}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
              title={isMuted ? 'Unmute' : 'Mute'}
              onClick={onMuteToggle}
            >
              <span
                className="video-hud-icon pointer-events-none inline-flex size-full items-center justify-center"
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
