import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useAudioController } from '../audio/useAudio';
import { ChunkErrorBoundary } from '../shell/ChunkErrorBoundary';
import type { VideoSource } from '../sse/types';
import { useDisplayStore } from '../store';
import type { VideoHUDController } from './Hud';
import { VideoSlot } from './VideoSlot';
import { DEFAULT_ASPECT_RATIO, solveMultiCamLayout, type TileRect } from './multicamLayout';

function createLazyHud() {
  return lazy(() => import('./Hud').then((m) => ({ default: m.Hud })));
}

/**
 * Explicitly forces a layout reflow and multi-frame damage commit on the compositor.
 */
export function flushCompositorPaint(): void {
  if (typeof document === 'undefined') return;

  // eslint-disable-next-line @typescript-eslint/no-meaningless-void-operator -- reading the layout property forces a synchronous reflow
  void document.body.offsetHeight;

  let hb = document.getElementById('mm-compositor-heartbeat');
  if (!hb) {
    hb = document.createElement('div');
    hb.id = 'mm-compositor-heartbeat';
    hb.className = 'mm-compositor-heartbeat fixed right-0 bottom-0 size-px opacity-[0.999] pointer-events-none z-[99999] [contain:strict] overflow-hidden select-none [clip-path:inset(50%)] will-change-[transform,opacity] [html[data-visible="false"]_&]:[animation-play-state:paused] motion-reduce:animate-none';
    if (typeof hb.setAttribute === 'function') {
      hb.setAttribute('aria-hidden', 'true');
    }
    document.body.appendChild(hb);
  }

  const rAF =
    typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (cb: FrameRequestCallback) => setTimeout(cb, 16);

  let frameCount = 0;
  const step = (): void => {
    frameCount++;
    hb.dataset.flush = String(frameCount);
    hb.style.transform =
      frameCount % 2 === 1 ? 'translateZ(0) scale(1.001)' : 'translateZ(0) scale(1)';
    // eslint-disable-next-line @typescript-eslint/no-meaningless-void-operator -- reading the layout property forces a synchronous reflow
    void document.body.offsetHeight;

    if (frameCount < 2) {
      rAF(step);
    }
  };

  rAF(step);
}

function readFallbackViewport(): { width: number; height: number } {
  if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
    return { width: window.innerWidth, height: window.innerHeight };
  }
  return { width: 1920, height: 1080 };
}

function getTileLabel(stream: VideoSource): string {
  const title = stream.title?.trim();
  return title ? title : stream.id;
}

function buildMultiCamTileStyle(
  rect: TileRect | undefined,
  isFocused: boolean,
  isObscured: boolean,
): React.CSSProperties {
  if (isFocused) {
    return {
      position: 'absolute',
      left: '0%',
      top: '0%',
      width: '100%',
      height: '100%',
      opacity: 1,
      pointerEvents: 'auto',
      zIndex: 30,
    };
  }
  return {
    position: 'absolute',
    left: `${rect?.leftPct ?? 0}%`,
    top: `${rect?.topPct ?? 0}%`,
    width: `${rect?.widthPct ?? 100}%`,
    height: `${rect?.heightPct ?? 100}%`,
    ...(isObscured ? { opacity: 0, pointerEvents: 'none', zIndex: 5 } : {}),
  };
}

function resolveHudPrimaryStream(
  isMultiCam: boolean,
  multiStreams: readonly VideoSource[] | undefined,
  focusedId: string | null,
  primaryStream: VideoSource | null,
): VideoSource | null {
  if (!isMultiCam) return primaryStream;
  if (focusedId) {
    return multiStreams?.find((s) => s.id === focusedId) ?? null;
  }
  return multiStreams?.[0] ?? null;
}

/**
 * VideoStage React component rendering #video-stage, slots, and HUD.
 */
export function VideoStage(): React.JSX.Element {
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null);
  const hudControllerRef = useRef<VideoHUDController | null>(null);
  const [hudComponent, setHudComponent] = useState(() => createLazyHud());

  const audioController = useAudioController();
  const videoState = useDisplayStore((s) => s.video);

  const mode = videoState.mode;
  const multiStreams = videoState.streams;
  const isStreamStack = Boolean(multiStreams && multiStreams.length > 0);
  const isMultiCam = Boolean(multiStreams && multiStreams.length > 1);
  const isActive =
    mode === 'video' &&
    Boolean(videoState.primary || videoState.pip || isStreamStack);

  const primaryStream = videoState.primary || null;
  const pipStream = videoState.pip || null;

  const [isSwapped, setIsSwapped] = useState(false);
  const [focusedStreamId, setFocusedStreamId] = useState<string | null>(null);
  const [aspectRatios, setAspectRatios] = useState<Record<string, number>>({});
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>(readFallbackViewport);

  const effectiveSwapped = !isStreamStack && Boolean(pipStream) && isSwapped;
  const effectiveFocusedStreamId =
    isMultiCam && focusedStreamId && multiStreams?.some((s) => s.id === focusedStreamId)
      ? focusedStreamId
      : null;

  // Observe #video-stage dimensions so portrait and landscape displays pack optimally.
  useEffect(() => {
    if (!stageNode) return;

    const updateSize = (width: number, height: number): void => {
      const next = width > 0 && height > 0 ? { width, height } : readFallbackViewport();
      setStageSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
    };

    const rect = stageNode.getBoundingClientRect();
    updateSize(rect.width, rect.height);

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(stageNode);
    return () => {
      observer.disconnect();
    };
  }, [stageNode]);

  // Sync HUD stream state whenever effectiveSwapped, focus, or videoState changes
  useEffect(() => {
    hudControllerRef.current?.syncStream();
  }, [effectiveSwapped, effectiveFocusedStreamId, videoState]);

  // Carousel coordination on video presentation mode entry/exit
  const prevActiveRef = useRef(false);
  useEffect(() => {
    if (isActive && !prevActiveRef.current) {
      prevActiveRef.current = true;
      try {
        useDisplayStore.getState().pause();
      } catch {
        // ignore
      }
      const win =
        typeof window !== 'undefined'
          ? (window as unknown as { carousel?: { pause?: () => void } })
          : null;
      win?.carousel?.pause?.();
    } else if (!isActive && prevActiveRef.current) {
      prevActiveRef.current = false;
      setIsSwapped(false);
      setFocusedStreamId(null);
      try {
        useDisplayStore.getState().resume();
      } catch {
        // ignore
      }
      const win =
        typeof window !== 'undefined'
          ? (window as unknown as { carousel?: { resume?: () => void } })
          : null;
      win?.carousel?.resume?.();
      flushCompositorPaint();
    }
  }, [isActive]);

  // Clean up carousel state on unmount
  useEffect(() => {
    return () => {
      if (prevActiveRef.current) {
        try {
          useDisplayStore.getState().resume();
        } catch {
          // ignore
        }
        const win =
          typeof window !== 'undefined'
            ? (window as unknown as { carousel?: { resume?: () => void } })
            : null;
        win?.carousel?.resume?.();
        flushCompositorPaint();
      }
    };
  }, []);

  const handlePrimarySlotClick = () => {
    if (effectiveSwapped && primaryStream && pipStream) {
      setIsSwapped(false);
    }
  };

  const handlePipSlotClick = () => {
    if (!effectiveSwapped && primaryStream && pipStream) {
      setIsSwapped(true);
    }
  };

  // Per-slot failure isolation
  const handlePrimarySlotFailure = () => {
    if (effectiveSwapped && pipStream) {
      // Primary was in corner dock; dismiss dock and leave pip full-screen
      useDisplayStore.setState((s) => ({
        video: { ...s.video, primary: null },
      }));
    } else {
      // Full screen presentation primary failed
      useDisplayStore.setState({
        video: { mode: 'widgets', primary: null, pip: null },
      });
      flushCompositorPaint();
    }
  };

  const handlePipSlotFailure = () => {
    if (!primaryStream) {
      // Primary stream was already lost; PiP was sole active stream, exit to widgets mode
      setIsSwapped(false);
      useDisplayStore.setState({
        video: { mode: 'widgets', primary: null, pip: null },
      });
      flushCompositorPaint();
      return;
    }

    if (effectiveSwapped) {
      // Swapped PiP was full-screen; unswap and promote primary back to full-screen
      setIsSwapped(false);
      useDisplayStore.setState((s) => ({
        video: { ...s.video, pip: null },
      }));
    } else {
      // PiP dock failed; dismiss dock while primary remains full-screen
      useDisplayStore.setState((s) => ({
        video: { ...s.video, pip: null },
      }));
    }
  };

  const handleAspectRatio = (id: string, ratio: number): void => {
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    setAspectRatios((prev) => {
      const existing = prev[id];
      if (existing !== undefined && Math.abs(existing - ratio) < 0.01) {
        return prev;
      }
      return { ...prev, [id]: ratio };
    });
  };

  const handleMultiCamFocusToggle = (streamId: string): void => {
    setFocusedStreamId((prev) => (prev === streamId ? null : streamId));
    hudControllerRef.current?.showHUD();
  };

  const handleMultiCamSlotFailure = (failedId: string): void => {
    if (focusedStreamId === failedId) {
      setFocusedStreamId(null);
    }
    const current = useDisplayStore.getState().video.streams ?? [];
    const remaining = current.filter((item) => item.id !== failedId);
    if (remaining.length === 0) {
      useDisplayStore.setState({
        video: { mode: 'widgets', primary: null, pip: null },
      });
      flushCompositorPaint();
      return;
    }
    const first = remaining[0];
    useDisplayStore.setState({
      video: {
        mode: 'video',
        primary: first ? { ...first, muted: false } : null,
        pip: null,
        streams: remaining,
      },
    });
  };

  const resolvedRemoteUrl =
    (typeof document !== 'undefined' && document.body.dataset.remoteUrl) ||
    (typeof window !== 'undefined' &&
      (window as unknown as { MIRRORMERE_REMOTE_URL?: string }).MIRRORMERE_REMOTE_URL) ||
    '';

  const handleHudController = (hud: VideoHUDController | null) => {
    hudControllerRef.current = hud;
    if (typeof window !== 'undefined') {
      if (hud) {
        window.videoHUD = hud;
      } else {
        delete window.videoHUD;
      }
    }
  };

  const handleHudError = () => {
    setHudComponent(() => createLazyHud());
  };

  const HudComponent = hudComponent;

  const multiCamRects = isStreamStack && multiStreams
    ? solveMultiCamLayout(
        stageSize.width,
        stageSize.height,
        multiStreams.map((stream) => ({
          id: stream.id,
          aspectRatio: aspectRatios[stream.id] ?? DEFAULT_ASPECT_RATIO,
        })),
      )
    : null;

  const hudPrimaryStream = resolveHudPrimaryStream(
    isStreamStack,
    multiStreams,
    effectiveFocusedStreamId,
    primaryStream,
  );

  return (
    <div
      id="video-stage"
      ref={setStageNode}
      className={`video-stage group fixed inset-0 z-[100] flex h-screen w-screen items-center justify-center overflow-hidden bg-black transition-opacity duration-[250ms] ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none${isActive ? ' active pointer-events-auto opacity-100' : ' pointer-events-none opacity-0'}`}
      data-swapped={effectiveSwapped ? 'true' : undefined}
      data-multicam={isMultiCam ? 'true' : undefined}
      data-focused-stream={effectiveFocusedStreamId ?? undefined}
      style={{ display: isActive ? 'flex' : 'none' }}
    >
      {/* Keep keyed tile slots mounted for any non-empty streams stack so 1<->2 transitions never remount/reconnect live media. */}
      {isStreamStack && multiStreams ? (
        multiStreams.map((stream, index) => {
          const isFocused = effectiveFocusedStreamId === stream.id;
          const isObscured = effectiveFocusedStreamId !== null && !isFocused;
          const isPresentationPrimary =
            effectiveFocusedStreamId !== null ? isFocused : index === 0;
          const tileStyle = buildMultiCamTileStyle(
            multiCamRects?.get(stream.id),
            isFocused,
            isObscured,
          );

          return (
            <VideoSlot
              key={stream.id}
              id={`video-stream-slot-${stream.id}`}
              className={`video-multicam-tile absolute box-border flex items-center justify-center overflow-hidden bg-black transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none${isFocused ? ' z-30 border-none' : ' z-10 border border-border'}${isObscured ? ' is-obscured pointer-events-none z-[5] opacity-0' : ' opacity-100'}`}
              stream={stream}
              isPipSlot={false}
              isPresentationPrimary={isPresentationPrimary}
              isSwapped={false}
              remoteUrl={resolvedRemoteUrl}
              audioController={audioController}
              onSlotFailure={() => {
                handleMultiCamSlotFailure(stream.id);
              }}
              onAspectRatio={handleAspectRatio}
              tileLabel={getTileLabel(stream)}
              isFocused={isFocused}
              onTileFocusToggle={
                isMultiCam
                  ? () => {
                      handleMultiCamFocusToggle(stream.id);
                    }
                  : undefined
              }
              style={tileStyle}
            />
          );
        })
      ) : (
        <>
          <VideoSlot
            id="video-primary-slot"
            className="video-primary-slot absolute inset-0 z-10 flex size-full items-center justify-center overflow-hidden bg-black transition-[transform,opacity,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.25,1,0.5,1)] group-data-[swapped=true]:inset-auto group-data-[swapped=true]:right-7 group-data-[swapped=true]:bottom-7 group-data-[swapped=true]:z-50 group-data-[swapped=true]:aspect-video group-data-[swapped=true]:h-auto group-data-[swapped=true]:w-[360px] group-data-[swapped=true]:max-w-[35vw] group-data-[swapped=true]:rounded-2xl group-data-[swapped=true]:border-[2.5px] group-data-[swapped=true]:border-danger group-data-[swapped=true]:shadow-glass group-data-[swapped=true]:hover:scale-[1.02] group-data-[swapped=true]:active:scale-[0.98] dark:group-data-[swapped=true]:border-accent motion-reduce:transition-none"
            stream={primaryStream}
            isPipSlot={false}
            isPresentationPrimary={!effectiveSwapped}
            isSwapped={effectiveSwapped}
            remoteUrl={resolvedRemoteUrl}
            audioController={audioController}
            onSlotClick={handlePrimarySlotClick}
            onSlotFailure={handlePrimarySlotFailure}
            onAspectRatio={handleAspectRatio}
            style={effectiveSwapped && !primaryStream ? { display: 'none' } : undefined}
          />
          <VideoSlot
            id="video-pip-slot"
            className="video-pip-slot absolute right-7 bottom-7 z-50 flex aspect-video w-[360px] max-w-[35vw] items-center justify-center overflow-hidden rounded-2xl border-[2.5px] border-danger bg-black shadow-glass touch-manipulation select-none transition-[transform,opacity,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.25,1,0.5,1)] hover:scale-[1.02] active:scale-[0.98] group-data-[swapped=true]:inset-0 group-data-[swapped=true]:z-10 group-data-[swapped=true]:aspect-auto group-data-[swapped=true]:size-full group-data-[swapped=true]:max-w-full group-data-[swapped=true]:rounded-none group-data-[swapped=true]:border-none group-data-[swapped=true]:shadow-none group-data-[swapped=true]:hover:scale-100 dark:border-accent motion-reduce:transition-none"
            stream={pipStream}
            isPipSlot={true}
            isPresentationPrimary={effectiveSwapped}
            isSwapped={effectiveSwapped}
            remoteUrl={resolvedRemoteUrl}
            audioController={audioController}
            onSlotClick={handlePipSlotClick}
            onSlotFailure={handlePipSlotFailure}
            onAspectRatio={handleAspectRatio}
            style={!pipStream ? { display: 'none' } : { display: 'flex' }}
          />
        </>
      )}
      {isActive ? (
        <ChunkErrorBoundary
          label="video-hud"
          fallback={null}
          onError={handleHudError}
        >
          <Suspense fallback={null}>
            <HudComponent
              controllerRef={handleHudController}
              videoManager={{
                isSwapped: effectiveSwapped,
                serverPrimary: hudPrimaryStream,
                serverPip: isStreamStack ? null : pipStream,
                focusedStreamId: effectiveFocusedStreamId,
                remoteUrl: resolvedRemoteUrl,
              }}
              remoteUrl={resolvedRemoteUrl}
              stageElement={stageNode}
            />
          </Suspense>
        </ChunkErrorBoundary>
      ) : null}
    </div>
  );
}
