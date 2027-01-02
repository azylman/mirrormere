import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Spinner } from '@azylman/aerial-ui/spinner';
import { Text } from '@azylman/aerial-ui/text';
import { useEffect, useRef, useState } from 'react';
import type { VideoSource } from '../sse/types';
import { useTouchForwarding } from './useTouchForwarding';
import { useWebRTCStream } from './useWebRTCStream';
import { useHlsStream } from './useHlsStream';
import { useVerifiedVideoReady } from './frameGuard';
import { defaultSnapshotCache } from './snapshotCache';

interface AudioManagerLike {
  registerMediaElement?: (el: HTMLMediaElement, volumeScale?: number) => void;
  unregisterMediaElement?: (el: HTMLMediaElement) => void;
}

export interface VideoSlotProps {
  id: string;
  className: string;
  stream: VideoSource | null;
  isPipSlot: boolean;
  isPresentationPrimary: boolean;
  isSwapped: boolean;
  remoteUrl?: string;
  touchForwardingEnabled?: boolean;
  audioController?: AudioManagerLike | null;
  onSlotClick?: () => void;
  onSlotFailure?: () => void;
  onAspectRatio?: ((id: string, aspectRatio: number) => void) | undefined;
  tileLabel?: string | undefined;
  isFocused?: boolean | undefined;
  onTileFocusToggle?: (() => void) | undefined;
  customFetch?: typeof fetch;
  RTCPeerConnectionClass?: typeof RTCPeerConnection;
  allowProtocolFallback?: boolean;
  style?: React.CSSProperties | undefined;
}

function normalizeStreamProtocol(type?: string): 'webrtc' | 'hls' | 'mjpeg' {
  const t = (type || 'webrtc').toLowerCase();
  return t === 'mjpeg' || t === 'hls' ? t : 'webrtc';
}

function getStreamKey(stream: VideoSource | null): string | null {
  return stream ? `${stream.id}:${stream.stream_url}:${stream.type}` : null;
}

function resolvePosterSrc(stream: VideoSource | null, isWebRTCWaiting: boolean): string | null {
  if (!stream || !isWebRTCWaiting) return null;
  const rawPosterUrl = stream.poster_url?.trim() || '';
  if (rawPosterUrl) {
    return defaultSnapshotCache.get(rawPosterUrl)?.objectUrl ?? rawPosterUrl;
  }
  return defaultSnapshotCache.get(stream.stream_url)?.objectUrl ?? null;
}

function reportElementAspectRatio(
  stream: VideoSource | null,
  onAspectRatio: ((id: string, aspectRatio: number) => void) | undefined,
  width: number,
  height: number,
): void {
  if (!stream || !onAspectRatio || width <= 0 || height <= 0) return;
  onAspectRatio(stream.id, width / height);
}

function getAccessibleTileName(tileLabel: string | undefined, stream: VideoSource | null, id: string): string {
  return tileLabel || stream?.id || id;
}

function getMediaLabel(stream: VideoSource): string {
  const title = stream.title?.trim();
  return title ? title : `Stream ${stream.id}`;
}

function useSlotAudioFocus(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  protocol: 'webrtc' | 'hls' | 'mjpeg',
  isPresentationPrimary: boolean,
  audioController: AudioManagerLike | null | undefined,
  stream: VideoSource | null,
): void {
  const streamId = stream?.id;
  const volumeScale = stream?.volume_scale;
  useEffect(() => {
    const el = videoRef.current;
    if (!el || protocol === 'mjpeg') return;

    if (isPresentationPrimary) {
      el.muted = false;
      audioController?.registerMediaElement?.(el, volumeScale);
    } else {
      el.muted = true;
      el.volume = 0;
      audioController?.unregisterMediaElement?.(el);
    }

    return () => {
      audioController?.unregisterMediaElement?.(el);
    };
  }, [videoRef, isPresentationPrimary, audioController, protocol, streamId, volumeScale]);
}

interface TileOverlayProps {
  accessibleTileName: string;
  isFocused: boolean | undefined;
  tileLabel: string | undefined;
  onTileFocusToggle: (() => void) | undefined;
  onPipClick: (() => void) | undefined;
}

function TileOverlay({
  accessibleTileName,
  isFocused,
  tileLabel,
  onTileFocusToggle,
  onPipClick,
}: TileOverlayProps): React.JSX.Element | null {
  if (!onPipClick && !onTileFocusToggle && !tileLabel) return null;
  const pressed = Boolean(isFocused);
  const focusLabel = pressed ? `Exit focus for ${accessibleTileName}` : `Focus ${accessibleTileName}`;
  return (
    <>
      {onPipClick ? (
        <Button
          type="button"
          variant="ghost"
          touchTarget
          className="video-pip-hit-target absolute inset-0 z-[var(--ae-z-sticky)] size-full touch-manipulation"
          aria-label={`Switch to ${accessibleTileName}`}
          onClick={(e) => {
            e.stopPropagation();
            onPipClick();
          }}
        />
      ) : null}
      {onTileFocusToggle ? (
        <Button
          type="button"
          variant="ghost"
          touchTarget
          className="video-multicam-hit-target absolute inset-0 z-[var(--ae-z-sticky)] size-full touch-manipulation"
          aria-label={focusLabel}
          aria-pressed={pressed}
          onClick={(e) => {
            e.stopPropagation();
            onTileFocusToggle();
          }}
        />
      ) : null}
      {tileLabel ? (
        <div
          className="pointer-events-none absolute right-3 bottom-3 left-3 z-[var(--ae-z-header)] flex min-w-0"
          aria-hidden="true"
        >
          <Badge
            tone="media"
            className="video-tile-badge max-w-full overflow-hidden"
          >
            <span className="min-w-0 truncate">{tileLabel}</span>
          </Badge>
        </div>
      ) : null}
    </>
  );
}

/**
 * VideoSlot renders a single video/image presentation slot with declarative media,
 * SVG wake spinner, audio focus registration, and protocol fallback.
 */
export function VideoSlot({
  id,
  className,
  stream,
  isPipSlot,
  isPresentationPrimary,
  remoteUrl,
  touchForwardingEnabled = true,
  audioController,
  onSlotClick,
  onSlotFailure,
  onAspectRatio,
  tileLabel,
  isFocused,
  onTileFocusToggle,
  customFetch,
  RTCPeerConnectionClass,
  allowProtocolFallback = true,
  style,
}: VideoSlotProps): React.JSX.Element {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [protocol, setProtocol] = useState<'webrtc' | 'hls' | 'mjpeg'>(() =>
    normalizeStreamProtocol(stream?.type),
  );

  const [isLoaded, setIsLoaded] = useState(false);
  const [isFadingOut, setIsFadingOut] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [showSpinner, setShowSpinner] = useState(() =>
    Boolean(isPresentationPrimary && !isPipSlot && stream),
  );

  const hasStream = Boolean(stream);
  const streamType = stream?.type;

  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearFadeTimer = () => {
    if (fadeTimerRef.current) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  };

  const dismissSpinner = () => {
    clearFadeTimer();
    setIsLoaded(true);
    setIsFadingOut(true);
    fadeTimerRef.current = setTimeout(() => {
      setShowSpinner(false);
      fadeTimerRef.current = null;
    }, 400);
  };

  const dismissSpinnerRef = useRef(dismissSpinner);
  useEffect(() => {
    dismissSpinnerRef.current = dismissSpinner;
  });

  // Clean up fade timer on unmount
  useEffect(() => {
    return () => {
      clearFadeTimer();
    };
  }, []);

  const [prevStreamKey, setPrevStreamKey] = useState<string | null>(() => getStreamKey(stream));
  const streamKey = getStreamKey(stream);

  if (streamKey !== prevStreamKey) {
    setPrevStreamKey(streamKey);
    setProtocol(normalizeStreamProtocol(streamType));
    setIsLoaded(false);
    setIsFadingOut(false);
    setPosterFailed(false);
    setShowSpinner(isPresentationPrimary && !isPipSlot && hasStream);
  }

  // Clear fade timer when stream identity changes
  useEffect(() => {
    clearFadeTimer();
  }, [streamKey]);

  // 12s spinner safety timeout (#777)
  useEffect(() => {
    if (!showSpinner || isLoaded) return;
    const safetyTimer = setTimeout(() => {
      dismissSpinnerRef.current();
    }, 12000);
    return () => { clearTimeout(safetyTimer); };
  }, [showSpinner, isLoaded]);

  // Audio focus registration on active full-screen video only
  useSlotAudioFocus(videoRef, protocol, isPresentationPrimary, audioController, stream);

  const handleWebRTCFallback = () => {
    if (allowProtocolFallback) {
      console.warn(`[MirrormereVideo] WebRTC failed for stream ${stream?.id}. Falling back to HLS.`);
      setProtocol('hls');
    } else {
      onSlotFailure?.();
    }
  };

  const handleHlsFallback = () => {
    if (allowProtocolFallback) {
      console.warn(`[MirrormereVideo] HLS failed for stream ${stream?.id}. Falling back to MJPEG.`);
      setProtocol('mjpeg');
    } else {
      onSlotFailure?.();
    }
  };

  const handleTerminalFailure = () => {
    console.warn(`[MirrormereVideo] Stream ${stream?.id} failed terminal protocol.`);
    onSlotFailure?.();
  };

  useWebRTCStream({
    videoRef,
    stream,
    enabled: Boolean(stream) && protocol === 'webrtc',
    fetchFn: customFetch,
    RTCPeerConnectionClass,
    onFallback: () => {
      dismissSpinner();
      handleWebRTCFallback();
    },
  });

  useHlsStream({
    videoRef,
    stream,
    enabled: Boolean(stream) && protocol === 'hls',
  });

  const isWebRTCActive = Boolean(stream) && protocol === 'webrtc';
  const isWebRTCFrameReady = useVerifiedVideoReady(videoRef, {
    enabled: isWebRTCActive,
    streamKey,
  });
  const isWebRTCWaiting = isWebRTCActive && !isWebRTCFrameReady && !isLoaded;
  const posterSrc = posterFailed ? null : resolvePosterSrc(stream, isWebRTCWaiting);

  useEffect(() => {
    if (isWebRTCActive && isWebRTCFrameReady && !isLoaded) {
      dismissSpinnerRef.current();
    }
  }, [isWebRTCActive, isWebRTCFrameReady, isLoaded]);

  const mediaRef = protocol === 'mjpeg' ? imgRef : videoRef;
  const touchHandlers = useTouchForwarding({
    enabled: Boolean(stream?.controllable) && isPresentationPrimary && touchForwardingEnabled,
    remoteUrl,
    mediaRef,
    customFetch,
  });

  const reportVideoAspectRatioRef = useRef<() => void>(() => { /* updated below */ });
  useEffect(() => {
    reportVideoAspectRatioRef.current = () => {
      const el = videoRef.current;
      if (el) reportElementAspectRatio(stream, onAspectRatio, el.videoWidth, el.videoHeight);
    };
  });

  useEffect(() => {
    const el = videoRef.current;
    if (!el || protocol === 'mjpeg') return;
    const handleResize = () => {
      reportVideoAspectRatioRef.current();
    };
    el.addEventListener('resize', handleResize);
    return () => {
      el.removeEventListener('resize', handleResize);
    };
  }, [protocol, stream?.id]);

  const accessibleTileName = getAccessibleTileName(tileLabel, stream, id);
  const isVideoWaiting = isWebRTCWaiting;
  const videoClassName = isVideoWaiting
    ? 'video-stream-media block size-full touch-none bg-media-stage object-contain opacity-0'
    : 'video-stream-media block size-full touch-none bg-media-stage object-contain';
  const videoWaitingAttr = isVideoWaiting ? 'true' : undefined;
  const interactionProps = isPresentationPrimary ? touchHandlers : {};

  return (
    <div
      id={id}
      className={className}
      style={style}
      data-stream-id={stream?.id}
      data-focused={isFocused ? 'true' : undefined}
    >
      {showSpinner && isPresentationPrimary && (
        <div
          role="status"
          aria-live="polite"
          className={`video-stream-spinner bg-media-scrim pointer-events-none absolute inset-0 z-[var(--ae-z-sticky)] flex flex-col items-center justify-center gap-4 transition-[opacity,visibility] ease-out motion-reduce:transition-none [[data-motion=reduced]_&]:transition-none${isFadingOut ? ' fade-out invisible opacity-0' : ''}`}
          aria-label="Waking Stream"
        >
          <span className="text-media-ink [html[data-visible='false']_&_svg]:[animation-play-state:paused] [html[data-motion='reduced']_&_svg]:[animation:none]">
            <Spinner size="md" />
          </span>
          <Text as="span" size="sm" weight="medium" tone="media">Waking Stream...</Text>
        </div>
      )}

      {stream && protocol === 'mjpeg' && (
        <img
          ref={imgRef}
          className="video-stream-media block size-full bg-media-stage object-contain"
          alt={getMediaLabel(stream)}
          src={stream.stream_url}
          onLoad={(e) => {
            dismissSpinner();
            reportElementAspectRatio(stream, onAspectRatio, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
          }}
          onError={() => {
            dismissSpinner();
            handleTerminalFailure();
          }}
          {...interactionProps}
        />
      )}

      {posterSrc && (
        <img
          className="video-stream-poster video-stream-media pointer-events-none absolute inset-0 block size-full bg-media-stage object-contain"
          src={posterSrc}
          alt=""
          aria-hidden="true"
          onError={() => {
            setPosterFailed(true);
          }}
        />
      )}

      {stream && protocol !== 'mjpeg' && (
        <video
          ref={videoRef}
          className={videoClassName}
          aria-label={getMediaLabel(stream)}
          autoPlay
          playsInline
          muted={!isPresentationPrimary}
          data-waiting={videoWaitingAttr}
          onLoadedMetadata={() => {
            reportVideoAspectRatioRef.current();
          }}
          onPlaying={protocol === 'webrtc' ? undefined : dismissSpinner}
          onLoadedData={protocol === 'webrtc' ? undefined : dismissSpinner}
          onError={() => {
            dismissSpinner();
            if (protocol === 'webrtc') {
              handleWebRTCFallback();
            } else {
              handleHlsFallback();
            }
          }}
          {...interactionProps}
        />
      )}

      <TileOverlay
        accessibleTileName={accessibleTileName}
        isFocused={isFocused}
        tileLabel={tileLabel}
        onTileFocusToggle={onTileFocusToggle}
        onPipClick={isPresentationPrimary ? undefined : onSlotClick}
      />
    </div>
  );
}
