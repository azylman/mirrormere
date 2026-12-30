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

      <button
        id="video-hud-play-btn"
        className="video-hud-btn video-hud-play video-hud-play-center pointer-events-auto absolute top-1/2 left-1/2 z-[85] inline-flex size-[104px] min-h-[104px] min-w-[104px] -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-glass-hairline bg-surface/85 p-0 text-ink shadow-glass transition-[transform,background-color,border-color,box-shadow] duration-150 ease-out hover:scale-[1.06] hover:border-accent active:scale-[0.96] motion-reduce:transition-none [&_svg]:size-[46px]"
        aria-label={isPaused ? 'Play' : 'Pause'}
        title={isPaused ? 'Play' : 'Pause'}
        style={{
          display: isPlaybackActive ? '' : 'none',
          pointerEvents: isPlaybackActive ? undefined : 'none',
        }}
        onPointerDown={(e) => { e.stopPropagation(); }}
        onClick={(e) => {
          e.stopPropagation();
          resetAutoFade();
          void handlePlayPauseToggle();
        }}
      >
        <span
          className="video-hud-icon pointer-events-none inline-flex size-full items-center justify-center text-[2.5rem]"
          id="video-hud-play-icon"
          data-icon={isPaused ? 'play' : 'pause'}
        >
          {isPaused ? <HudPlayIcon /> : <HudPauseIcon />}
        </span>
      </button>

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
