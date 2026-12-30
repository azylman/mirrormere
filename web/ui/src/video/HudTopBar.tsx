import { IconButton } from '@azylman/aerial-ui/icon-button';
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
        className="video-hud-capsule-top-left video-hud-nav-bar pointer-events-auto absolute top-6 left-6 z-[85] box-border flex flex-row items-center gap-2 rounded-[28px] border-[1.5px] border-border bg-surface/95 p-1.5 shadow-glass"
        id="video-hud-nav-bar"
        style={{ display: isMedia ? '' : 'none' }}
        onPointerDown={stopProp}
        onTouchStart={stopProp}
      >
        <IconButton
          variant="ghost"
          id="video-hud-back-btn"
          className="video-hud-btn video-hud-nav-btn inline-flex size-[42px] min-h-[42px] min-w-[42px] items-center justify-center rounded-full border border-border bg-surface-elevated p-0 text-[1.25rem] font-extrabold text-ink touch-manipulation select-none transition-[transform,background-color,border-color,color] duration-150 ease-out hover:border-accent hover:bg-surface active:scale-[0.94] motion-reduce:transition-none"
          aria-label="Back"
          title="Back"
          onClick={onBack}
        >
          <HudBackIcon />
        </IconButton>
        <IconButton
          variant="ghost"
          id="video-hud-home-btn"
          className="video-hud-btn video-hud-nav-btn inline-flex size-[42px] min-h-[42px] min-w-[42px] items-center justify-center rounded-full border border-border bg-surface-elevated p-0 text-[1.25rem] font-extrabold text-ink touch-manipulation select-none transition-[transform,background-color,border-color,color] duration-150 ease-out hover:border-accent hover:bg-surface active:scale-[0.94] motion-reduce:transition-none"
          aria-label="Home"
          title="Home"
          onClick={onHome}
        >
          <HudHomeIcon />
        </IconButton>
      </div>

      <span id="video-hud-title" className="video-hud-title pointer-events-auto absolute top-6 left-1/2 z-[85] box-border inline-flex h-[54px] min-h-[54px] max-w-[50vw] [transform:translateX(-50%)] items-center justify-center overflow-hidden rounded-[28px] border-[1.5px] border-border bg-surface/95 px-6 font-sans text-[1.15rem] font-bold text-ellipsis whitespace-nowrap text-ink shadow-glass">
        {titleText}
      </span>

      {/* Unified vertical frosted pill in upper right: Dismiss + Volume + Mute */}
      <div
        className="video-hud-capsule-top-right video-hud-side-rail pointer-events-auto absolute top-6 right-6 z-[85] box-border flex h-[270px] w-[54px] flex-col items-center justify-between rounded-[28px] border-[1.5px] border-border bg-surface/95 p-1.5 shadow-glass"
        id="video-hud-side-rail"
        onPointerDown={stopProp}
        onTouchStart={stopProp}
      >
        <IconButton
          variant="ghost"
          id="video-hud-dismiss-btn"
          className="video-hud-btn video-hud-dismiss inline-flex size-[42px] min-h-[42px] min-w-[42px] items-center justify-center rounded-full border border-border bg-surface-elevated p-0 text-[1rem] font-extrabold text-ink touch-manipulation select-none transition-[transform,background-color,border-color,color] duration-150 ease-out hover:border-accent hover:bg-surface active:scale-[0.94] motion-reduce:transition-none"
          aria-label="Dismiss Video"
          title="Dismiss Video"
          onClick={onDismiss}
        >
          ✕
        </IconButton>
        <div className="video-hud-volume-container my-1.5 box-border flex h-[110px] w-8 items-center justify-center py-1">
          <Slider.Root
            id="video-hud-volume-slider"
            className={`video-hud-volume-slider relative m-0 flex h-full w-7 justify-center touch-none transition-opacity duration-200 ease-out focus-within:outline-none motion-reduce:transition-none${isMuted ? ' muted opacity-40' : ''}`}
            size="touch"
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
              <Slider.Track className="video-hud-volume-track relative h-full w-2 rounded-full border-0 bg-border">
                <Slider.Indicator className="video-hud-volume-indicator rounded-full bg-danger dark:bg-accent" />
                <Slider.Thumb className="video-hud-volume-thumb box-border size-6 rounded-full border-[3px] border-surface bg-danger shadow-glass-sm active:scale-[1.15] dark:bg-accent" aria-label="Master Volume" />
              </Slider.Track>
            </Slider.Control>
          </Slider.Root>
        </div>
        <IconButton
          variant="ghost"
          id="video-hud-mute-btn"
          className={`video-hud-btn video-hud-mute inline-flex size-[42px] min-h-[42px] min-w-[42px] items-center justify-center rounded-full border bg-surface-elevated p-0 text-[1rem] touch-manipulation select-none transition-[transform,background-color,border-color,color] duration-150 ease-out hover:border-accent hover:bg-surface active:scale-[0.94] motion-reduce:transition-none${isMuted ? ' muted border-border text-ink-muted' : ' border-border text-ink'}`}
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
        </IconButton>
      </div>
    </div>
  );
}
