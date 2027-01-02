import { Badge } from '@azylman/aerial-ui/badge';
import { Card } from '@azylman/aerial-ui/card';
import { Spinner } from '@azylman/aerial-ui/spinner';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import { useEffect, useRef, useState } from 'react';
import type { WidgetComponentProps } from '../registry';
import { useWidget } from '../../store/hooks';
import { withNodeParam } from '../../node';
import { useDisplayStore } from '../../store';
import { useIsCurrentPane } from '../../carousel/PaneContext';
import { useDocumentVisible } from '../../lifecycle/visibility';
import { scheduleIdleStep } from '../../lifecycle/idle';
import { useVerifiedVideoReady } from '../../video/frameGuard';
import { defaultPrewarmPool } from '../../video/webrtcPrewarm';
import {
  activeAutoLiveStreams,
  attachTrackToVideo,
  buildTriggerPayload,
  computeMediaPresentation,
  computeStaggerDelayMs,
  deriveLiveViewFlags,
  exchangeWhepSDP,
  getPointerCoords,
  nowMs,
  parseLiveViewConfig,
  scheduleSnapshotRefresh,
  seedSnapshotElement,
  useAutoLiveMotion,
  useCachedSnapshotUrl,
  waitForIceGathering,
  type LiveViewConfig,
} from './liveViewHelpers';

export { activeAutoLiveStreams, computeStaggerDelayMs, parseLiveViewConfig, type LiveViewConfig };

function isFiniteSnapshotEndpoint(streamUrl: string): boolean {
  const raw = (streamUrl.split(/[?#]/)[0] ?? '').toLowerCase();
  let path = raw;
  try {
    path = new URL(raw, 'http://localhost').pathname.toLowerCase();
  } catch {
    /* keep raw path */
  }
  return (
    path.includes('/hearth-api/cameras/') ||
    /(?:^|\/)snapshot(?:$|[/.])/.test(path) ||
    path.startsWith('/api/camera_proxy/') ||
    /\.(?:jpe?g|png|webp)$/.test(path)
  );
}

function isContinuousMjpegUrl(
  streamType: LiveViewConfig['stream_type'],
  streamUrl: string,
): boolean {
  return streamType === 'mjpeg' && Boolean(streamUrl) && !isFiniteSnapshotEndpoint(streamUrl);
}

function prewarmIfWebRTC(expandStreamType: string, expandStreamUrl: string): void {
  if (expandStreamType === 'webrtc' && expandStreamUrl) {
    defaultPrewarmPool.prewarm(expandStreamUrl);
  }
}

function clearSafetyTimer(ref: { current: ReturnType<typeof setTimeout> | null }): void {
  if (ref.current) {
    clearTimeout(ref.current);
    ref.current = null;
  }
}

export function LiveViewWidget({ id }: WidgetComponentProps) {
  const entry = useWidget(id);
  const isCurrentPane = useIsCurrentPane();
  const isDocumentVisible = useDocumentVisible();
  const videoMode = useDisplayStore((s) => s.video.mode);

  const rawConfig = entry.meta?.config ?? entry.data;
  const config = parseLiveViewConfig(rawConfig, id);
  const {
    stream_url: streamUrl, stream_type: streamType, fit, title, poster_url: posterUrl,
    expand_on_click: expandOnClick, stream_id: streamId,
    controllable, control_url: controlUrl, expand_stream_url: expandStreamUrl, expand_stream_type: expandStreamType,
    refresh_interval_seconds: refreshIntervalSeconds, background_refresh_interval_seconds: backgroundRefreshIntervalSeconds,
    stagger_index: staggerIndex, idle_timeout_seconds: idleTimeoutSeconds,
    auto_live_on_motion_seconds: autoLiveOnMotionSeconds, max_auto_live_streams: maxAutoLiveStreams,
  } = config;

  const rootRef = useRef<HTMLElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [isIntersecting, setIsIntersecting] = useState(
    () => typeof IntersectionObserver !== 'function',
  );
  const [isIdle, setIsIdle] = useState(false);

  const epochRef = useRef(0);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const safetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pointerDownCoordsRef = useRef<{ x: number; y: number } | null>(null);
  const lastDragTimeRef = useRef(0);
  const lastTriggerTimeRef = useRef(0);

  const [prevVideoMode, setPrevVideoMode] = useState(videoMode);
  if (videoMode !== prevVideoMode) {
    setPrevVideoMode(videoMode);
    if (videoMode === 'video' && isLoading) setIsLoading(false);
    else if (prevVideoMode === 'video') setIsIntersecting(true);
  }

  const isPaneActive = isCurrentPane && isDocumentVisible && videoMode !== 'video';
  if (!isPaneActive && isIdle) setIsIdle(false);

  useEffect(() => {
    if (videoMode === 'video' && safetyTimerRef.current) {
      clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }
  }, [videoMode]);

  useEffect(() => {
    if (!isPaneActive) return;
    const idleMs = (idleTimeoutSeconds ?? 300) * 1000;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const armTimer = () => {
      if (timerId) clearTimeout(timerId);
      timerId = setTimeout(() => {
        setIsIdle(true);
        if (idleTimeoutSeconds !== undefined) {
          const store = useDisplayStore.getState();
          if (store.screen.currentScreen > 0) {
            store.setCurrentScreen(0);
            Promise.resolve(
              fetch(withNodeParam('api/screen/select'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ screen_index: 0 }),
              }),
            ).catch(() => { /* ignore */ });
          }
        }
      }, idleMs);
    };
    const handleActivity = () => { setIsIdle(false); armTimer(); };
    armTimer();
    window.addEventListener('pointerdown', handleActivity, { passive: true });
    window.addEventListener('touchstart', handleActivity, { passive: true });
    window.addEventListener('keydown', handleActivity, { passive: true });
    return () => {
      if (timerId) clearTimeout(timerId);
      window.removeEventListener('pointerdown', handleActivity);
      window.removeEventListener('touchstart', handleActivity);
      window.removeEventListener('keydown', handleActivity);
    };
  }, [isPaneActive, idleTimeoutSeconds]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver !== 'function') {
      setIsIntersecting(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === el) setIsIntersecting(entry.isIntersecting);
        }
      },
      { threshold: 0.1 },
    );
    observer.observe(el);
    return () => { observer.disconnect(); };
  }, []);

  const stopDecoders = (clearMjpeg = true) => {
    epochRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (pcRef.current) {
      try { pcRef.current.close(); } catch { /* ignore */ }
      pcRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
      try { videoRef.current.removeAttribute('src'); } catch { /* ignore */ }
      try { videoRef.current.pause(); } catch { /* ignore */ }
    }
    if (clearMjpeg && imgRef.current) {
      imgRef.current.src = '';
      try { imgRef.current.removeAttribute('src'); } catch { /* ignore */ }
    }
  };

  const isContinuousMjpegStream = isContinuousMjpegUrl(streamType, streamUrl);
  const {
    isFiniteSnapshot,
    clearMjpeg,
    snapshotKey,
    shouldPlay,
    shouldBackgroundRefresh,
    windowSec,
    canPollMotion,
  } = deriveLiveViewFlags({
    streamType,
    streamUrl,
    expandStreamUrl,
    isContinuousMjpegStream,
    isCurrentPane,
    isDocumentVisible,
    isIntersecting,
    videoMode,
    isIdle,
    autoLiveOnMotionSeconds,
  });
  const [cachedSnapshotUrl, setCachedSnapshotUrl] = useCachedSnapshotUrl(snapshotKey);

  useEffect(() => {
    if (!isDocumentVisible) {
      defaultPrewarmPool.clear();
    }
  }, [isDocumentVisible]);

  const activeAutoLive = useAutoLiveMotion(
    id, streamId, streamUrl, canPollMotion, windowSec, maxAutoLiveStreams ?? 2,
  );

  const effectiveType = activeAutoLive ? 'webrtc' : streamType;
  const effectiveUrl = activeAutoLive ? expandStreamUrl : streamUrl;
  const isWebRTCActive = shouldPlay && effectiveType === 'webrtc' && Boolean(effectiveUrl);
  const isWebRTCFrameReady = useVerifiedVideoReady(videoRef, {
    enabled: isWebRTCActive,
    streamKey: isWebRTCActive ? `${id}:${effectiveUrl}` : null,
  });

  useEffect(() => {
    if (!shouldPlay) {
      stopDecoders(clearMjpeg);
      return;
    }
    const epoch = ++epochRef.current;
    const ac = new AbortController();
    const isStale = (): boolean => epochRef.current !== epoch || ac.signal.aborted;
    const closeQuietly = (pc: RTCPeerConnection) => {
      try { pc.close(); } catch { /* ignore */ }
    };
    abortControllerRef.current = ac;

    if (effectiveType === 'mjpeg') {
      if (isContinuousMjpegStream) {
        if (imgRef.current) imgRef.current.src = streamUrl;
        return () => { stopDecoders(clearMjpeg); };
      }
      seedSnapshotElement(imgRef.current, streamUrl, false);
      const intervalSec = refreshIntervalSeconds ?? 15;
      if (intervalSec <= 0) return () => { stopDecoders(clearMjpeg); };
      const cancelRefresh = scheduleSnapshotRefresh(
        streamUrl,
        ac.signal,
        computeStaggerDelayMs(id, staggerIndex, 1600),
        intervalSec * 1000,
        true,
        isStale,
        (objectUrl) => {
          if (imgRef.current) imgRef.current.src = objectUrl;
          setCachedSnapshotUrl(objectUrl);
        },
      );
      return () => {
        cancelRefresh();
        stopDecoders(clearMjpeg);
      };
    }
    if (effectiveType === 'hls') {
      if (videoRef.current) {
        videoRef.current.muted = true;
        videoRef.current.volume = 0;
        videoRef.current.src = effectiveUrl;
        videoRef.current.play().catch(() => { /* autoplay can be refused; the element stays paused */ });
      }
      return () => { stopDecoders(clearMjpeg); };
    }

    const startWebRTC = async () => {
      if (videoRef.current) {
        videoRef.current.muted = true;
        videoRef.current.volume = 0;
      }
      const claimed = defaultPrewarmPool.claim(effectiveUrl);
      if (claimed) {
        pcRef.current = claimed.pc;
        if (videoRef.current) {
          videoRef.current.srcObject = claimed.stream;
          videoRef.current.play().catch(() => { /* autoplay can be refused; the element stays paused */ });
        }
        return;
      }
      const PeerConnection =
        typeof RTCPeerConnection !== 'undefined'
          ? RTCPeerConnection
          : (window as unknown as { RTCPeerConnection?: typeof RTCPeerConnection }).RTCPeerConnection;
      if (!PeerConnection) return;
      try {
        const pc = new PeerConnection();
        pcRef.current = pc;
        if (typeof pc.addTransceiver === 'function') pc.addTransceiver('video', { direction: 'recvonly' });
        pc.ontrack = (event) => {
          if (epochRef.current === epoch && videoRef.current) attachTrackToVideo(videoRef.current, event);
        };
        const offer = await pc.createOffer();
        if (isStale()) { closeQuietly(pc); return; }
        await pc.setLocalDescription(offer);
        if (isStale()) { closeQuietly(pc); return; }
        await waitForIceGathering(pc, ac.signal);
        if (isStale()) { closeQuietly(pc); return; }
        const answerSdp = await exchangeWhepSDP(effectiveUrl, pc.localDescription?.sdp ?? '', ac.signal);
        if (isStale()) { closeQuietly(pc); return; }
        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
        if (isStale()) { closeQuietly(pc); return; }
        videoRef.current?.play().catch(() => { /* autoplay can be refused; the element stays paused */ });
      } catch (err) {
        if (epochRef.current === epoch && !ac.signal.aborted) {
          console.warn(`[MirrormereLiveView] WebRTC negotiation error for ${id}:`, err);
        }
      }
    };

    const cancelScheduled = scheduleIdleStep(() => {
      if (!isStale()) void startWebRTC();
    }, 250);
    return () => {
      cancelScheduled();
      stopDecoders(clearMjpeg);
    };
  }, [shouldPlay, streamUrl, effectiveType, effectiveUrl, id, refreshIntervalSeconds, staggerIndex, clearMjpeg, isContinuousMjpegStream, setCachedSnapshotUrl]);

  useEffect(() => {
    if (!shouldBackgroundRefresh) return;
    const ac = new AbortController();
    seedSnapshotElement(imgRef.current, streamUrl, true);
    const bgIntervalSec = backgroundRefreshIntervalSeconds ?? 300;
    if (bgIntervalSec <= 0) {
      return () => { ac.abort(); };
    }
    const cancelRefresh = scheduleSnapshotRefresh(
      streamUrl,
      ac.signal,
      computeStaggerDelayMs(id, staggerIndex, 5000),
      bgIntervalSec * 1000,
      false,
      () => ac.signal.aborted,
      (objectUrl) => {
        if (imgRef.current) imgRef.current.src = objectUrl;
        setCachedSnapshotUrl(objectUrl);
      },
    );
    return () => {
      ac.abort();
      cancelRefresh();
    };
  }, [shouldBackgroundRefresh, streamUrl, id, backgroundRefreshIntervalSeconds, staggerIndex, setCachedSnapshotUrl]);

  const triggerExpand = async () => {
    if (!expandOnClick || isLoading || !streamUrl) return;
    const now = nowMs();
    if (now - lastTriggerTimeRef.current < 350) return;
    lastTriggerTimeRef.current = now;

    setIsLoading(true);
    clearSafetyTimer(safetyTimerRef);
    safetyTimerRef.current = setTimeout(() => {
      setIsLoading(false);
      safetyTimerRef.current = null;
    }, 2000);

    const payload = buildTriggerPayload(config);

    prewarmIfWebRTC(expandStreamType, expandStreamUrl);

    if (controllable && controlUrl) {
      fetch(controlUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: streamId, action: 'wake' }),
      }).catch((err: unknown) => {
        console.warn('[MirrormereLiveView] Wake action failed:', err);
      });
    }

    try {
      const res = await fetch('api/video/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`Trigger failed with HTTP ${res.status}`);
    } catch (err) {
      console.warn(`[MirrormereLiveView] Trigger failed for ${streamId}:`, err);
      setIsLoading(false);
      clearSafetyTimer(safetyTimerRef);
    }
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    pointerDownCoordsRef.current = getPointerCoords(e);
  };
  const handlePointerUp = (e: React.PointerEvent) => {
    const start = pointerDownCoordsRef.current;
    pointerDownCoordsRef.current = null;
    const coords = getPointerCoords(e);
    if (start && coords && Math.hypot(coords.x - start.x, coords.y - start.y) >= 15) {
      lastDragTimeRef.current = nowMs();
      return;
    }
    void triggerExpand();
  };
  const handleClick = () => {
    if (nowMs() - lastDragTimeRef.current < 400) return;
    void triggerExpand();
  };

  useEffect(() => () => {
    if (safetyTimerRef.current) {
      clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }
  }, []);

  const { showImg, videoStyle } = computeMediaPresentation(
    streamType,
    isFiniteSnapshot,
    activeAutoLive,
    isWebRTCActive,
    isWebRTCFrameReady,
    cachedSnapshotUrl,
  );

  // Keep bg-media-stage on the viewport so fit: contain letterbox stays dark in both Card and div modes without overriding Card surface classes.
  const viewport = (
    <div className="live-view-viewport absolute inset-0 isolate flex h-full w-full min-w-0 items-center justify-center overflow-hidden bg-media-stage">
      <img ref={imgRef} className={`live-view-mjpeg absolute inset-0 w-full h-full block ${fit === 'cover' ? 'object-cover' : 'object-contain'}`} alt={title} src={cachedSnapshotUrl ?? undefined} style={showImg ? undefined : { display: 'none' }} />
      <video ref={videoRef} className={`live-view-media absolute inset-0 w-full h-full block ${fit === 'cover' ? 'object-cover' : 'object-contain'}`} aria-label={title || 'Live view'} autoPlay playsInline muted poster={posterUrl || undefined} style={videoStyle} />
      <Badge tone="media" className="live-view-badge pointer-events-none absolute left-2 top-2 max-w-[calc(100%-1rem)] overflow-hidden">
        <StatusDot tone="ok" className="live-view-dot shrink-0" />
        <span className="live-view-title min-w-0 truncate">{title}</span>
      </Badge>
      <div role="status" aria-live="polite" aria-label="Opening live view" className={`live-view-spinner pointer-events-none absolute inset-0 z-[var(--ae-z-sticky)] items-center justify-center bg-media-scrim text-media-ink [html[data-visible='false']_&_svg]:[animation-play-state:paused] [html[data-motion='reduced']_&_svg]:[animation:none] ${isLoading ? 'flex' : 'hidden'}`}>
        <Spinner size="md" />
      </div>
    </div>
  );

  if (expandOnClick) {
    return (
      <Card padding="none" variant="recessed" interactive className={`widget-live-view relative flex-1 w-full h-full min-h-0 min-w-0 overflow-hidden select-none${isLoading ? ' loading' : ''}`} render={<button ref={rootRef as React.RefObject<HTMLButtonElement | null>} type="button" className="touch-manipulation" aria-label={title ? `Expand ${title}` : 'Expand live view'} data-fit={fit} data-expand="true" onPointerDown={handlePointerDown} onPointerUp={handlePointerUp} onClick={handleClick} />}>
        {viewport}
      </Card>
    );
  }

  return (
    <Card ref={rootRef as React.RefObject<HTMLDivElement | null>} padding="none" variant="recessed" className={`widget-live-view relative flex-1 w-full h-full min-h-0 min-w-0 overflow-hidden select-none${isLoading ? ' loading' : ''}`} data-fit={fit} data-expand="false">
      {viewport}
    </Card>
  );
}
