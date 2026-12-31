import { Button } from '@azylman/aerial-ui/button';
import {
  HudPauseIcon,
  HudPlayIcon,
} from './HudIcons';
import { HudTopBar } from './HudTopBar';
import { HudTransportBar } from './HudTransportBar';
import {
  useHudController,
  type HudProps,
  type VideoHUDHandle,
} from './useHudController';

export {
  VideoHUDController,
  type HudProps,
} from './useHudController';

declare global {
  interface Window {
    videoHUD?: VideoHUDHandle;
    MirrormereHUD?: {
      VideoHUDController: unknown;
    };
  }
}

/**
 * Hud React component rendering the declarative #video-hud-overlay, navigation,
 * volume rail, central play/pause transport, and scrubbable progress bar.
 */
export function Hud(props: HudProps = {}) {
  const {
    overlayRef,
    isVisible,
    playerState,
    titleText,
    isMedia,
    isPlaybackActive,
    isPaused,
    volume,
    isMuted,
    hasProgress,
    isScrubbing,
    currentTimeStr,
    totalTimeStr,
    progressPercent,
    resetAutoFade,
    handlePlayPauseToggle,
    handleBack,
    handleHome,
    handleDismiss,
    handleSliderInput,
    handleSliderCommit,
    handleMuteToggle,
    handleCaptions,
    handlePrevious,
    handleRewind,
    handleFastForward,
    handleNext,
    onTrackPointerDown,
    onTrackPointerMove,
    onTrackPointerUp,
    onTrackPointerCancel,
  } = useHudController(props);

  // Button clicks fire and forget: the controller actions track their own pending state,
  // and the returned promises exist for programmatic callers that need to await them.
  return (
    <div
      id="video-hud-overlay"
      className={`video-hud-overlay pointer-events-none absolute inset-0 z-[80] box-border flex flex-col justify-between bg-transparent p-6 transition-[opacity,visibility] duration-300 ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none${isVisible ? ' visible opacity-100' : ' invisible opacity-0'}`}
      ref={overlayRef}
      data-player-state={playerState}
    >
      <HudTopBar
        titleText={titleText}
        isMedia={isMedia}
        volume={volume}
        isMuted={isMuted}
        onBack={() => { void handleBack(); }}
        onHome={() => { void handleHome(); }}
        onDismiss={handleDismiss}
        onVolumeInput={handleSliderInput}
        onVolumeCommit={handleSliderCommit}
        onMuteToggle={handleMuteToggle}
      />

      {/* Scale Button iconOnly touchTarget (48px) to the 104px kiosk target without violating tsx-ui-component-override. */}
      <div
        className="pointer-events-none absolute top-1/2 left-1/2 z-[85] -translate-x-1/2 -translate-y-1/2 scale-[2.1667]"
        style={{ display: isPlaybackActive ? '' : 'none' }}
      >
        <Button
          type="button"
          variant="secondary"
          size="md"
          iconOnly
          touchTarget
          id="video-hud-play-btn"
          className={`video-hud-btn video-hud-play video-hud-play-center${isPlaybackActive ? ' pointer-events-auto' : ' pointer-events-none'}`}
          aria-label={isPaused ? 'Play' : 'Pause'}
          title={isPaused ? 'Play' : 'Pause'}
          onPointerDown={(e) => { e.stopPropagation(); }}
          onClick={(e) => {
            e.stopPropagation();
            resetAutoFade();
            void handlePlayPauseToggle();
          }}
        >
          <span
            className="video-hud-icon pointer-events-none inline-flex size-full items-center justify-center [&_svg]:size-[22px]"
            id="video-hud-play-icon"
            data-icon={isPaused ? 'play' : 'pause'}
          >
            {isPaused ? <HudPlayIcon /> : <HudPauseIcon />}
          </span>
        </Button>
      </div>

      <HudTransportBar
        isPlaybackActive={isPlaybackActive}
        hasProgress={hasProgress}
        isScrubbing={isScrubbing}
        currentTimeStr={currentTimeStr}
        totalTimeStr={totalTimeStr}
        progressPercent={progressPercent}
        onCaptions={() => { void handleCaptions(); }}
        onPrevious={() => { void handlePrevious(); }}
        onRewind={() => { void handleRewind(); }}
        onFastForward={() => { void handleFastForward(); }}
        onNext={() => { void handleNext(); }}
        onTrackPointerDown={onTrackPointerDown}
        onTrackPointerMove={onTrackPointerMove}
        onTrackPointerUp={onTrackPointerUp}
        onTrackPointerCancel={onTrackPointerCancel}
      />
    </div>
  );
}
