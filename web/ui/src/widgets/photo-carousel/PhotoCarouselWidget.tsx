import { useEffect, useRef, useState } from 'react';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import { useIsCurrentPane } from '../../carousel/PaneContext';
import { useDocumentVisible } from '../../lifecycle/visibility';
import { useDisplayStore } from '../../store';
import { HudNextIcon, HudPauseIcon, HudPlayIcon, HudPrevIcon } from '../../video/HudIcons';
import {
  EMPTY_PHOTOS, DEFAULT_CYCLE_SECONDS, PHOTO_CONTROLS_HIDE_MS, PHOTO_PAUSE_INACTIVITY_MS,
  photoDeckStateById, getPhotoItemKey, selectPreloadPhotoIndices,
  parsePhotoCarouselData, getBackdropPhotoURL, getSizedPhotoURL, useContainerSize,
  registerEmberSyncListener, usePhotoSlideshowTransition, resolvePhotoCarouselSourceAndUrl,
  formatPhotoMetadataLabel, hasMultiplePhotoAlbums, resolvePhotoFitMode, resolveSlideRenderFit,
  getDiptychOrientation, getDiptychSlotSize, isCompanionPhotoForOrientation,
  isVideoPhoto, isGifPhoto, getVideoStreamURL,
  type ContainerSize, type DiptychOrientation, type EmberSyncListener,
  type PhotoCarouselConfig, type PhotoFitMode, type PhotoItem, type SlideTransitionState,
} from './photoCarouselHelpers';

export {
  parsePhotoCarouselData, getBackdropPhotoURL, getSizedPhotoURL, photoDeckStateById,
  getPhotoItemKey, selectNextPhotoIndex, selectPrevPhotoIndex, selectPreloadPhotoIndices,
  formatPhotoOverlayDate, formatPhotoMetadataLabel, hasMultiplePhotoAlbums,
  isPortraitPhoto, isLandscapePhoto, isWideContainer, isTallContainer,
  selectCompanionPortraitIndex, selectCompanionLandscapeIndex,
  resolvePhotoFitMode, resolveSlideRenderFit,
  isVideoPhoto, isGifPhoto, getVideoStreamURL, VIDEO_STREAM_SUFFIXES,
  PHOTO_CONTROLS_HIDE_MS, PHOTO_PAUSE_INACTIVITY_MS,
} from './photoCarouselHelpers';

declare global {
  interface Window {
    EmberBridge?: {
      syncGooglePhotosAlbum?: (albumUrl: string) => void;
      connectGooglePhotos?: (albumUrl: string) => void;
    } | undefined;
    onEmberPhotosSynced?: (payload: unknown) => void;
  }
}

const LAYER_BASE = 'absolute inset-0 m-auto backface-hidden will-change-[opacity]';
const LAYER_CONTAIN = `${LAYER_BASE} max-w-[calc(100%-28px)] max-h-[calc(100%-28px)] w-auto h-auto object-contain object-center rounded-2xl shadow-xl`;
const LAYER_COVER = `${LAYER_BASE} max-w-full max-h-full w-full h-full object-cover object-[50%_25%] rounded-none shadow-none`;
const BACKDROP_LAYER = 'absolute -inset-[30px] w-[calc(100%+60px)] h-[calc(100%+60px)] object-cover blur-[32px] saturate-[1.2] brightness-[0.82] scale-[1.08] backface-hidden will-change-[opacity]';
const FADE_CLS = (active: boolean) => (active ? 'transition-opacity duration-[850ms] ease-in-out' : 'transition-none');
const NAV_BTN = 'w-[42px] h-[42px] min-w-[42px] min-h-[42px] p-0 rounded-full border-[1.5px] cursor-pointer inline-flex items-center justify-center shrink-0 touch-manipulation select-none transition-[transform,background-color,border-color,color,box-shadow] duration-150 ease-in-out active:scale-[0.94] [&_svg]:block [&_svg]:pointer-events-none [&_svg]:shrink-0';
const NAV_BTN_IDLE = `${NAV_BTN} bg-surface-elevated border-border text-accent hover:bg-surface hover:border-accent/40`;
const DIPTYCH_MEDIA = 'w-full h-full max-w-full max-h-full min-w-0 min-h-0 object-cover';

function PhotoCarouselLoading() {
  return <div className="photo-loading flex items-center justify-center h-full text-ink-muted text-[0.95rem] font-bold"><span>Loading photos...</span></div>;
}

interface PhotoCarouselEmptyProps {
  source: 'share_url' | 'ember_bridge';
  needsAuth: boolean;
  syncError: boolean;
  albumUrl: string;
}

function PhotoCarouselEmpty({ source, needsAuth, syncError, albumUrl }: PhotoCarouselEmptyProps) {
  let emptyTitle = 'No photos in shared album';
  if (source === 'ember_bridge') emptyTitle = needsAuth ? 'Google Photos sign-in required' : syncError ? 'Photo sync failed' : 'No photos available';
  const canConnect = source === 'ember_bridge' && albumUrl.trim() !== '' && typeof window !== 'undefined' && typeof window.EmberBridge?.connectGooglePhotos === 'function';
  return (
    <div className="photo-empty flex flex-col items-center justify-center h-full text-center gap-2 p-6 text-ink-muted">
      <span className="empty-icon text-[2rem] mb-2">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect width="18" height="18" x="3" y="3" rx="2" ry="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
        </svg>
      </span>
      <span className="empty-title text-[0.85rem] font-bold text-ink-muted">{emptyTitle}</span>
      {canConnect && (
        <button type="button" className="photo-connect-btn mt-2 bg-accent-solid text-accent-fg border-0 rounded-full px-[18px] py-2 text-[0.85rem] font-bold cursor-pointer shadow-glass-sm touch-manipulation select-none transition-[transform,filter] duration-150 ease-in-out hover:brightness-110 active:scale-[0.96]" onClick={(e) => { e.stopPropagation(); window.EmberBridge?.connectGooglePhotos?.(albumUrl); }}>Connect Google Photos</button>
      )}
    </div>
  );
}

function imgPriorityProps(isCurrentPane: boolean): { loading: 'eager' | 'lazy'; fetchPriority?: 'low' } {
  return isCurrentPane ? { loading: 'eager' } : { loading: 'lazy', fetchPriority: 'low' };
}

function PhotoBackdrop({ currentUrl, nextUrl, isTransitioning, hasBackdrop, isCurrentPane }: { currentUrl: string; nextUrl: string; isTransitioning: boolean; hasBackdrop: boolean; isCurrentPane: boolean }) {
  const priority = imgPriorityProps(isCurrentPane);
  const fade = FADE_CLS(isTransitioning);
  return (
    <div className={`photo-backdrop-container absolute inset-0 w-full h-full overflow-hidden pointer-events-none z-[1] ${hasBackdrop ? 'block' : 'hidden'}`} aria-hidden="true">
      <img className={`photo-backdrop-layer photo-backdrop-current ${BACKDROP_LAYER} ${fade}`} src={currentUrl} alt="" decoding="async" {...priority} style={{ opacity: isTransitioning ? 0 : 1 }} />
      <img className={`photo-backdrop-layer photo-backdrop-next ${BACKDROP_LAYER} ${fade}`} src={isTransitioning ? nextUrl : undefined} alt="" decoding="async" {...priority} style={{ opacity: isTransitioning ? 1 : 0 }} />
    </div>
  );
}

function PhotoMediaSlot({
  url, rawUrl, isVideo, isGif, canPlay, isCurrentPane, playingVideoUrl, streamSuffixIndex, videoClass, imgClass, slideFit, style,
  onPlayVideo, onStopVideo, onVideoEnded, onVideoError,
}: {
  url: string; rawUrl?: string | undefined; isVideo?: boolean | undefined; isGif?: boolean | undefined; canPlay: boolean; isCurrentPane: boolean; playingVideoUrl: string | null; streamSuffixIndex: number;
  videoClass: string; imgClass: string; slideFit?: 'cover' | 'contain'; style?: React.CSSProperties;
  onPlayVideo: (rawUrl?: string) => void; onStopVideo: () => void; onVideoEnded: () => void; onVideoError: () => void;
}) {
  const isPlayable = Boolean(isVideo || isGif);
  const isPlaying = canPlay && Boolean(playingVideoUrl && isPlayable && rawUrl && playingVideoUrl === rawUrl);
  const activeImgUrl = isPlaying && isGif ? url.replace(/-k$/, '') : url;
  return (
    <>
      {isPlaying && isVideo ? (
        <video key={rawUrl} className={videoClass} data-slide-fit={slideFit} src={getVideoStreamURL(rawUrl, streamSuffixIndex)} poster={url || undefined} autoPlay playsInline onClick={(e) => { e.stopPropagation(); onStopVideo(); }} onEnded={onVideoEnded} onError={onVideoError} />
      ) : (
        <img
          className={imgClass}
          data-slide-fit={slideFit}
          src={activeImgUrl || undefined}
          alt="Photo"
          decoding="async"
          {...imgPriorityProps(isCurrentPane)}
          style={style}
          onClick={isPlaying && isGif ? (e) => { e.stopPropagation(); onStopVideo(); } : undefined}
        />
      )}
      {canPlay && isPlayable && Boolean(rawUrl) && !isPlaying && (
        <button type="button" className="photo-video-play-btn absolute top-[14px] right-[14px] z-[3] w-11 h-11 min-w-11 min-h-11 p-0 rounded-full bg-surface-elevated border-[1.5px] border-border text-accent cursor-pointer inline-flex items-center justify-center shrink-0 touch-manipulation select-none shadow-glass-sm transition-[transform,background-color,border-color,color,box-shadow] duration-150 ease-in-out hover:bg-surface hover:border-accent/40 hover:scale-[1.06] active:scale-[0.95] [&_svg]:block [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:w-[22px] [&_svg]:h-[22px]" aria-label="Play video" onClick={(e) => { e.stopPropagation(); onPlayVideo(rawUrl); }}><HudPlayIcon /></button>
      )}
    </>
  );
}

function PhotoForeground({
  currentUrl, currentSecondaryUrl, currentRawUrl, currentSecondaryRawUrl, currentIsVideo, currentSecondaryIsVideo, currentIsGif, currentSecondaryIsGif,
  currentFit, currentDiptychOrientation, nextUrl, nextSecondaryUrl, nextFit, nextDiptychOrientation,
  isTransitioning, isStepping, isCurrentPane, playingVideoUrl, streamSuffixIndex, onPlayVideo, onStopVideo, onVideoEnded, onVideoError,
}: {
  currentUrl: string; currentSecondaryUrl?: string | undefined; currentRawUrl?: string | undefined; currentSecondaryRawUrl?: string | undefined;
  currentIsVideo?: boolean; currentSecondaryIsVideo?: boolean; currentIsGif?: boolean; currentSecondaryIsGif?: boolean;
  currentFit: 'cover' | 'contain'; currentDiptychOrientation: DiptychOrientation;
  nextUrl: string; nextSecondaryUrl?: string | undefined; nextFit: 'cover' | 'contain'; nextDiptychOrientation: DiptychOrientation;
  isTransitioning: boolean; isStepping: boolean; isCurrentPane: boolean; playingVideoUrl: string | null; streamSuffixIndex: number;
  onPlayVideo: (rawUrl?: string) => void; onStopVideo: () => void; onVideoEnded: () => void; onVideoError: () => void;
}) {
  const canPlay = !isTransitioning && !isStepping;
  const fade = FADE_CLS(isTransitioning);
  const fadeOutStyle = { opacity: isTransitioning ? 0 : 1 };
  const fadeInStyle = { opacity: isTransitioning ? 1 : 0 };
  const shared = { canPlay, isCurrentPane, playingVideoUrl, streamSuffixIndex, onPlayVideo, onStopVideo, onVideoEnded, onVideoError };
  const curVert = currentDiptychOrientation === 'vertical' ? ' photo-foreground-diptych--vertical grid-cols-1 grid-rows-2' : ' grid-cols-2';
  const nextVert = nextDiptychOrientation === 'vertical' ? ' photo-foreground-diptych--vertical grid-cols-1 grid-rows-2' : ' grid-cols-2';
  const priority = imgPriorityProps(isCurrentPane);
  const curFitCls = currentFit === 'contain' ? LAYER_CONTAIN : LAYER_COVER;
  const nextFitCls = nextFit === 'contain' ? LAYER_CONTAIN : LAYER_COVER;
  const vidCls = 'photo-video-player absolute top-0 left-0 w-full h-full object-cover object-center z-[2] cursor-pointer';
  const singleVidCls = currentFit === 'contain' ? `photo-layer photo-current photo-video-player ${LAYER_CONTAIN} z-[2] cursor-pointer dither` : `photo-layer photo-current ${vidCls} dither`;
  return (
    <div className="photo-foreground-container absolute inset-0 w-full h-full flex items-center justify-center z-[2] p-0 box-border">
      {currentSecondaryUrl ? (
        <div className={`photo-layer photo-current photo-foreground-diptych absolute inset-0 grid gap-0 w-full h-full items-center justify-items-center box-border${curVert} dither ${fade}`} data-slide-fit="cover" style={fadeOutStyle}>
          <div className="photo-diptych-slot relative w-full h-full overflow-hidden"><PhotoMediaSlot {...shared} url={currentUrl} rawUrl={currentRawUrl} isVideo={currentIsVideo} isGif={currentIsGif} videoClass={`photo-diptych-item ${vidCls} ${DIPTYCH_MEDIA} dither`} imgClass={`photo-diptych-item photo-current ${DIPTYCH_MEDIA} object-[50%_25%] dither`} /></div>
          <div className="photo-diptych-slot relative w-full h-full overflow-hidden"><PhotoMediaSlot {...shared} url={currentSecondaryUrl} rawUrl={currentSecondaryRawUrl} isVideo={currentSecondaryIsVideo} isGif={currentSecondaryIsGif} videoClass={`photo-diptych-item ${vidCls} ${DIPTYCH_MEDIA} dither`} imgClass={`photo-diptych-item photo-current-secondary ${DIPTYCH_MEDIA} object-[50%_25%] dither`} /></div>
        </div>
      ) : (
        <PhotoMediaSlot {...shared} url={currentUrl} rawUrl={currentRawUrl} isVideo={currentIsVideo} isGif={currentIsGif} videoClass={singleVidCls} imgClass={`photo-layer photo-current ${curFitCls} ${fade} dither`} slideFit={currentFit} style={fadeOutStyle} />
      )}
      {nextSecondaryUrl ? (
        <div className={`photo-layer photo-next photo-foreground-diptych absolute inset-0 grid gap-0 w-full h-full items-center justify-items-center box-border pointer-events-none${nextVert} dither ${fade}`} data-slide-fit="cover" style={fadeInStyle}>
          <img className={`photo-diptych-item photo-next ${DIPTYCH_MEDIA} object-[50%_25%] dither`} src={isTransitioning && nextUrl ? nextUrl : undefined} alt="Photo" decoding="async" {...priority} />
          <img className={`photo-diptych-item photo-next-secondary ${DIPTYCH_MEDIA} object-[50%_25%] dither`} src={isTransitioning && nextSecondaryUrl ? nextSecondaryUrl : undefined} alt="Photo" decoding="async" {...priority} />
        </div>
      ) : (
        <img className={`photo-layer photo-next ${nextFitCls} ${fade} pointer-events-none dither`} data-slide-fit={nextFit} src={isTransitioning && nextUrl ? nextUrl : undefined} alt="Photo" decoding="async" {...priority} style={fadeInStyle} />
      )}
    </div>
  );
}

function PhotoMetadataOverlay({ photo, secondaryPhoto, showAlbumName }: { photo?: PhotoItem | undefined; secondaryPhoto?: PhotoItem | undefined; showAlbumName: boolean }) {
  const meta = formatPhotoMetadataLabel(photo, showAlbumName, secondaryPhoto);
  return meta ? <div className="photo-metadata-overlay absolute bottom-0 left-0 right-0 z-[3] pt-5 px-4 pb-3 bg-linear-to-t from-black/60 to-transparent text-[0.72rem] font-medium tracking-[0.01em] leading-[1.3] text-right whitespace-pre overflow-hidden text-ellipsis text-[rgb(var(--ae-dark-ink-rgb)/0.92)] text-shadow-[0_1px_2px_rgb(var(--ae-dark-canvas-rgb)/0.7)] pointer-events-none select-none" aria-label={meta.text}>{meta.text}</div> : null;
}

function isAwaitingContainerMeasure(containerSize: ContainerSize): boolean {
  return containerSize.width === 0 && containerSize.height === 0 && typeof ResizeObserver === 'function';
}

function PhotoPreloadPool({ photos, baseIndex, widgetId, containerSize, fitMode }: {
  photos: readonly PhotoItem[]; baseIndex: number; widgetId: string;
  containerSize: ContainerSize; fitMode: PhotoFitMode;
}) {
  if (isAwaitingContainerMeasure(containerSize)) {
    return null;
  }
  const indices = selectPreloadPhotoIndices(photos, baseIndex, photoDeckStateById.get(widgetId)?.seenKeys, 1).slice(0, 1);
  if (indices.length === 0) return null;
  return (
    <div className="photo-preload-pool absolute w-px h-px opacity-0 pointer-events-none overflow-hidden -z-[1]" aria-hidden="true">
      {indices.map((idx) => {
        const p = photos[idx];
        const rawUrl = p?.url ?? p?.URL;
        const isGif = isGifPhoto(p);
        const renderFit = resolveSlideRenderFit(fitMode, p, containerSize, false);
        const smartCrop = renderFit === 'cover';
        return (
          <span key={getPhotoItemKey(p, idx)}>
            {renderFit === 'contain' ? (
              <img className="w-px h-px opacity-0 pointer-events-none overflow-hidden" src={getBackdropPhotoURL(rawUrl, isGif)} decoding="async" loading="eager" fetchPriority="low" alt="" />
            ) : null}
            <img className="w-px h-px opacity-0 pointer-events-none overflow-hidden" src={getSizedPhotoURL(rawUrl, containerSize, isVideoPhoto(p), isGif, smartCrop)} decoding="async" loading="eager" fetchPriority="low" alt="" />
          </span>
        );
      })}
    </div>
  );
}

interface PhotoTransportControlsProps {
  visible: boolean; isPaused: boolean; onPrev: () => void; onNext: () => void; onTogglePause: () => void;
}
function PhotoTransportControls({ visible, isPaused, onPrev, onNext, onTogglePause }: PhotoTransportControlsProps) {
  return (
    <div className={`photo-transport-controls absolute bottom-[14px] left-1/2 -translate-x-1/2 z-[4] inline-flex flex-row items-center justify-center gap-2 p-1.5 rounded-full bg-surface/95 dark:bg-surface-elevated/90 border-[1.5px] border-border dark:border-accent/25 shadow-glass box-border transition-[opacity,background-color,border-color,box-shadow] duration-200 ease-in-out${visible ? ' visible opacity-100 pointer-events-auto' : ' opacity-0 pointer-events-none'}`} onClick={(e) => { e.stopPropagation(); }}>
      <button type="button" className={`photo-nav-btn photo-nav-prev ${NAV_BTN_IDLE}`} aria-label="Previous photo" onClick={(e) => { e.stopPropagation(); onPrev(); }}><HudPrevIcon /></button>
      <button type="button" className={`photo-nav-btn photo-pause-pill ${isPaused ? `${NAV_BTN} bg-accent-solid border-accent-solid text-accent-fg shadow-glass-sm hover:bg-accent-solid-hover hover:border-accent-solid-hover hover:text-accent-fg` : NAV_BTN_IDLE}`} aria-label={isPaused ? 'Resume slideshow' : 'Pause slideshow'} aria-pressed={isPaused} data-paused={isPaused ? 'true' : 'false'} onClick={(e) => { e.stopPropagation(); onTogglePause(); }}>
        {isPaused ? <HudPlayIcon /> : <HudPauseIcon />}
      </button>
      <button type="button" className={`photo-nav-btn photo-nav-next ${NAV_BTN_IDLE}`} aria-label="Next photo" onClick={(e) => { e.stopPropagation(); onNext(); }}><HudNextIcon /></button>
    </div>
  );
}

function usePhotoControls(
  isPaused: boolean,
  setIsPaused: React.Dispatch<React.SetStateAction<boolean>>,
) {
  const [controlsVisible, setControlsVisible] = useState(false);
  const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pauseInactivityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showControls = () => {
    setControlsVisible(true);
    if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    controlsTimerRef.current = setTimeout(() => {
      setControlsVisible(false);
      controlsTimerRef.current = null;
    }, PHOTO_CONTROLS_HIDE_MS);
  };

  const resetPauseInactivityTimer = () => {
    if (pauseInactivityTimerRef.current) clearTimeout(pauseInactivityTimerRef.current);
    pauseInactivityTimerRef.current = setTimeout(() => {
      setIsPaused(false);
      pauseInactivityTimerRef.current = null;
    }, PHOTO_PAUSE_INACTIVITY_MS);
  };

  const togglePause = () => {
    if (!isPaused) {
      setIsPaused(true);
      resetPauseInactivityTimer();
    } else {
      setIsPaused(false);
      if (pauseInactivityTimerRef.current) {
        clearTimeout(pauseInactivityTimerRef.current);
        pauseInactivityTimerRef.current = null;
      }
      showControls();
    }
  };

  useEffect(() => () => {
    if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    if (pauseInactivityTimerRef.current) clearTimeout(pauseInactivityTimerRef.current);
  }, []);

  return { controlsVisible, showControls, resetPauseInactivityTimer, togglePause };
}

function useEmberAlbumSync(id: string, source: 'share_url' | 'ember_bridge', albumUrl: string) {
  const [needsAuth, setNeedsAuth] = useState(false);
  const [syncError, setSyncError] = useState(false);

  useEffect(() => {
    if (
      source !== 'ember_bridge' ||
      !albumUrl ||
      typeof window === 'undefined' ||
      typeof window.EmberBridge?.syncGooglePhotosAlbum !== 'function'
    ) {
      return;
    }

    const listener: EmberSyncListener = (rawPayload) => {
      let payload = rawPayload as Record<string, unknown> | null;
      if (typeof rawPayload === 'string') {
        try { payload = JSON.parse(rawPayload) as Record<string, unknown> | null; } catch { return; }
      }
      if (!payload || typeof payload !== 'object') return;

      if (payload.needs_auth === true) {
        setNeedsAuth(true);
        setSyncError(false);
      } else if (payload.ok === false) {
        setSyncError(true);
        setNeedsAuth(false);
      } else if (Array.isArray(payload.photos) && payload.photos.length > 0) {
        setNeedsAuth(false);
        setSyncError(false);
        fetch('api/widgets/' + encodeURIComponent(id) + '/photos', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ photos: payload.photos }),
        }).catch(() => { /* best-effort: the next Ember sync retries */ });
      }
    };

    const unbind = registerEmberSyncListener(listener);
    window.EmberBridge.syncGooglePhotosAlbum(albumUrl);
    const intervalTimer = setInterval(() => {
      window.EmberBridge?.syncGooglePhotosAlbum?.(albumUrl);
    }, 300_000);

    return () => {
      unbind();
      clearInterval(intervalTimer);
    };
  }, [source, albumUrl, id]);

  return { needsAuth, syncError };
}

function resolveSlideLayerState(
  photos: readonly PhotoItem[], safeIndex: number, currentCompanionIndex: number | null,
  transitionState: SlideTransitionState | null, containerSize: ContainerSize, fitMode: PhotoFitMode,
) {
  const awaitingMeasure = isAwaitingContainerMeasure(containerSize);
  const orientation = getDiptychOrientation(containerSize, fitMode);
  const slotSize = getDiptychSlotSize(containerSize, orientation);
  const resolveSlide = (idx: number | null, fixedCompanionIdx: number | null) => {
    if (idx === null) {
      return {
        photo: undefined, fgUrl: '', backdropUrl: '', rawUrl: undefined, isVideo: false, isGif: false,
        companionIdx: null, companionPhoto: undefined, companionFgUrl: '', companionRawUrl: undefined,
        companionIsVideo: false, companionIsGif: false, renderFit: 'cover' as const, diptychOrientation: null as DiptychOrientation,
      };
    }
    const photo = photos[idx];
    const isVideo = isVideoPhoto(photo), isGif = isGifPhoto(photo);
    const rawUrl = photo?.url ?? photo?.URL;
    const companionIdx = orientation && fixedCompanionIdx !== null && isCompanionPhotoForOrientation(photo, orientation) && isCompanionPhotoForOrientation(photos[fixedCompanionIdx], orientation) ? fixedCompanionIdx : null;
    const hasCompanion = companionIdx !== null;
    const renderFit = resolveSlideRenderFit(fitMode, photo, containerSize, hasCompanion);
    const fgUrl = rawUrl && !awaitingMeasure ? getSizedPhotoURL(rawUrl, hasCompanion ? slotSize : containerSize, isVideo, isGif, renderFit === 'cover') : '';
    const backdropUrl = rawUrl ? getBackdropPhotoURL(rawUrl, isGif) : '';
    const companionPhoto = companionIdx !== null ? photos[companionIdx] : undefined;
    const companionIsVideo = isVideoPhoto(companionPhoto), companionIsGif = isGifPhoto(companionPhoto);
    const companionRawUrl = companionPhoto?.url ?? companionPhoto?.URL;
    const companionFgUrl = companionRawUrl && !awaitingMeasure ? getSizedPhotoURL(companionRawUrl, slotSize, companionIsVideo, companionIsGif, true) : '';
    return {
      photo, fgUrl, backdropUrl, rawUrl, isVideo, isGif, companionIdx, companionPhoto,
      companionFgUrl, companionRawUrl, companionIsVideo, companionIsGif, renderFit,
      diptychOrientation: hasCompanion ? orientation : null,
    };
  };
  const isTransitioning = Boolean(transitionState?.active);
  const current = resolveSlide(safeIndex, currentCompanionIndex);
  const next = resolveSlide(isTransitioning && transitionState ? transitionState.nextIndex : null, isTransitioning && transitionState ? transitionState.companionIndex : null);
  const active = isTransitioning && next.photo ? next : current;
  const activeIndex = isTransitioning && transitionState ? transitionState.nextIndex : safeIndex;
  const hasBackdrop = current.renderFit === 'contain' || (isTransitioning && next.renderFit === 'contain');
  return { isTransitioning, current, next, active, activeIndex, hasBackdrop };
}

function shouldClearVideoPlayback({
  playingVideoUrl, playingSlideKey, slideKey, isTransitioning, transitionState, isCurrentPane, isDocumentVisible, isVideoMode, current,
}: {
  playingVideoUrl: string | null; playingSlideKey: string | null; slideKey: string; isTransitioning: boolean;
  transitionState: SlideTransitionState | null; isCurrentPane: boolean; isDocumentVisible: boolean; isVideoMode: boolean;
  current: { isVideo: boolean; isGif: boolean; rawUrl?: string | undefined; companionIsVideo: boolean; companionIsGif: boolean; companionRawUrl?: string | undefined };
}): boolean {
  if (playingVideoUrl === null) return false;
  const matchesPrimary = Boolean((current.isVideo || current.isGif) && current.rawUrl && playingVideoUrl === current.rawUrl);
  const matchesSecondary = Boolean((current.companionIsVideo || current.companionIsGif) && current.companionRawUrl && playingVideoUrl === current.companionRawUrl);
  return (
    playingSlideKey !== slideKey ||
    isTransitioning ||
    transitionState !== null ||
    !isCurrentPane ||
    !isDocumentVisible ||
    isVideoMode ||
    (!matchesPrimary && !matchesSecondary)
  );
}

export const PHOTO_PRELOAD_DELAY_MS = 4000;

export function PhotoCarouselWidget({ id }: WidgetComponentProps) {
  const entry = useWidget(id);
  const isCurrentPane = useIsCurrentPane();
  const isDocumentVisible = useDocumentVisible();
  const isVideoMode = useDisplayStore((s) => s.video.mode === 'video');
  const config = entry.meta?.config as PhotoCarouselConfig | undefined;
  const fitMode = resolvePhotoFitMode(config);
  const data = parsePhotoCarouselData(entry.data);
  const hasLoaded = entry.state !== 'loading' && Array.isArray(data.photos);
  const { source, albumUrl } = resolvePhotoCarouselSourceAndUrl(config, data);
  const { needsAuth, syncError } = useEmberAlbumSync(id, source, albumUrl);
  const photos = Array.isArray(data.photos) ? data.photos : EMPTY_PHOTOS;
  const cycleIntervalSeconds = Math.max(5, Number(data.cycle_interval_seconds) || DEFAULT_CYCLE_SECONDS);

  const [isPaused, setIsPaused] = useState(false);
  const [preloadActivated, setPreloadActivated] = useState(false);
  const [playingVideoUrl, setPlayingVideoUrl] = useState<string | null>(null);
  const [playingSlideKey, setPlayingSlideKey] = useState<string | null>(null);
  const [steppingRawUrl, setSteppingRawUrl] = useState<string | null>(null);
  const [streamSuffixIndex, setStreamSuffixIndex] = useState(0);

  useEffect(() => {
    if (!isCurrentPane || preloadActivated || !hasLoaded || photos.length === 0) return;
    const timer = window.setTimeout(() => {
      setPreloadActivated(true);
    }, PHOTO_PRELOAD_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isCurrentPane, preloadActivated, hasLoaded, photos.length]);
  const { controlsVisible, showControls, resetPauseInactivityTimer, togglePause } = usePhotoControls(isPaused, setIsPaused);
  const { rootRef, containerSize, containerSizeRef } = useContainerSize();
  const containerDiptychOrientation = getDiptychOrientation(containerSize, fitMode);
  const { safeIndex, currentCompanionIndex, transitionState, stepPhoto } = usePhotoSlideshowTransition({
    id, photos, cycleIntervalSeconds, isCurrentPane, isDocumentVisible, isVideoMode, isPaused: isPaused || playingVideoUrl !== null, containerSizeRef,
    fitMode, diptychOrientation: containerDiptychOrientation,
  });
  const resetDeckTimer = () => { const deck = photoDeckStateById.get(id); if (deck) deck.remainingMs = cycleIntervalSeconds * 1000; };
  const { isTransitioning, current, next, active, activeIndex, hasBackdrop } = resolveSlideLayerState(
    photos, safeIndex, currentCompanionIndex, transitionState, containerSize, fitMode,
  );
  const slideKey = `${safeIndex}:${current.rawUrl ?? ''}:${current.companionIdx ?? ''}:${current.companionRawUrl ?? ''}`;
  if (steppingRawUrl !== null && (isTransitioning || current.rawUrl !== steppingRawUrl)) setSteppingRawUrl(null);
  const isStepping = steppingRawUrl !== null && steppingRawUrl === (current.rawUrl ?? null);
  if (shouldClearVideoPlayback({ playingVideoUrl, playingSlideKey, slideKey, isTransitioning, transitionState, isCurrentPane, isDocumentVisible, isVideoMode, current })) {
    setPlayingVideoUrl(null); setPlayingSlideKey(null); setStreamSuffixIndex(0); resetDeckTimer();
  }
  const onPlayVideo = (rawUrl?: string) => {
    if (!rawUrl || isTransitioning || isStepping) return;
    resetDeckTimer(); setStreamSuffixIndex(0); setPlayingSlideKey(slideKey); setPlayingVideoUrl(rawUrl);
  };
  const onStopVideo = () => { resetDeckTimer(); setPlayingVideoUrl(null); setPlayingSlideKey(null); setStreamSuffixIndex(0); };
  const onVideoEnded = () => { resetDeckTimer(); setPlayingVideoUrl(null); setPlayingSlideKey(null); setStreamSuffixIndex(0); };
  const onVideoError = () => { if (streamSuffixIndex < 2) setStreamSuffixIndex((idx) => idx + 1); else onStopVideo(); };
  const handleStep = (direction: 'prev' | 'next') => {
    setPlayingVideoUrl(null); setPlayingSlideKey(null); setStreamSuffixIndex(0); setSteppingRawUrl(current.rawUrl ?? null); showControls(); if (isPaused) resetPauseInactivityTimer(); stepPhoto(direction);
  };
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (photos.length <= 1) return;
    if (e.clientX > 0) {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width > 0 && e.clientX - rect.left < rect.width / 3) { handleStep('prev'); return; }
    }
    handleStep('next');
  };
  const showAlbumName = (Array.isArray(config?.albums) && config.albums.length > 1) || hasMultiplePhotoAlbums(photos);

  return (
    <div ref={rootRef} className="widget-photo-carousel dither relative flex-1 w-full h-full min-h-0 overflow-hidden p-0 bg-surface border-0 rounded-3xl shadow-none box-border cursor-pointer select-none" data-fit={active.renderFit} data-has-backdrop={hasBackdrop ? 'true' : 'false'} onClick={hasLoaded && photos.length > 0 ? handleClick : undefined}>
      {!hasLoaded ? (
        <PhotoCarouselLoading />
      ) : photos.length === 0 ? (
        <PhotoCarouselEmpty source={source} needsAuth={needsAuth} syncError={syncError} albumUrl={albumUrl} />
      ) : (
        <div className="photo-viewport dither absolute inset-0 w-full h-full overflow-hidden rounded-3xl flex items-center justify-center bg-surface">
          <PhotoBackdrop currentUrl={current.backdropUrl} nextUrl={next.backdropUrl} isTransitioning={isTransitioning} hasBackdrop={hasBackdrop} isCurrentPane={isCurrentPane} />
          <PhotoForeground
            currentUrl={current.fgUrl} currentSecondaryUrl={current.companionFgUrl || undefined}
            currentRawUrl={current.rawUrl} currentSecondaryRawUrl={current.companionRawUrl}
            currentIsVideo={current.isVideo} currentSecondaryIsVideo={current.companionIsVideo}
            currentIsGif={current.isGif} currentSecondaryIsGif={current.companionIsGif}
            currentFit={current.renderFit} currentDiptychOrientation={current.diptychOrientation}
            nextUrl={next.fgUrl} nextSecondaryUrl={next.companionFgUrl || undefined}
            nextFit={next.renderFit} nextDiptychOrientation={next.diptychOrientation}
            isTransitioning={isTransitioning} isStepping={isStepping} isCurrentPane={isCurrentPane}
            playingVideoUrl={playingVideoUrl} streamSuffixIndex={streamSuffixIndex}
            onPlayVideo={onPlayVideo} onStopVideo={onStopVideo} onVideoEnded={onVideoEnded} onVideoError={onVideoError}
          />
          {preloadActivated ? (
            <PhotoPreloadPool photos={photos} baseIndex={activeIndex} widgetId={id} containerSize={containerSize} fitMode={fitMode} />
          ) : null}
          <PhotoMetadataOverlay photo={active.photo} secondaryPhoto={active.companionPhoto} showAlbumName={showAlbumName} />
          {photos.length > 1 && (
            <PhotoTransportControls
              visible={controlsVisible || isPaused} isPaused={isPaused}
              onPrev={() => { handleStep('prev'); }} onNext={() => { handleStep('next'); }} onTogglePause={togglePause}
            />
          )}
        </div>
      )}
    </div>
  );
}
