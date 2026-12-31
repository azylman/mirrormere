import { MaskIcon } from '@azylman/aerial-ui/icon';
import { Button } from '@azylman/aerial-ui/button';
import { Spinner } from '@azylman/aerial-ui/spinner';
import tvIconUrl from '../assets/icons/tv.svg';
import { useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useVideo } from '../store/hooks';

export interface HeaderVideoButtonProps {
  enabled?: boolean;
  streamId?: string;
  streamUrl?: string;
  controlUrl?: string;
  remoteUrl?: string;
  type?: string;
  priority?: string;
  controllable?: boolean;
  fetchFn?: typeof fetch;
}

function resolveRemoteUrl(propsRemoteUrl?: string, datasetRemoteUrl?: string): string {
  const winRemoteUrl =
    typeof window !== 'undefined'
      ? (window as unknown as { MIRRORMERE_REMOTE_URL?: string }).MIRRORMERE_REMOTE_URL
      : undefined;
  return (propsRemoteUrl ?? datasetRemoteUrl ?? winRemoteUrl ?? '').trim().replace(/\/+$/, '');
}

function buildVideoIconWrapClass(isLoading: boolean, hasError: boolean): string {
  return [
    'inline-flex transition-opacity duration-200 ease-out motion-reduce:transition-none',
    isLoading ? 'opacity-15' : '',
    hasError ? 'animate-pulse motion-reduce:animate-none' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function HeaderVideoButton(props: HeaderVideoButtonProps = {}) {
  const video = useVideo();
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);

  const startCoordRef = useRef<{ x: number; y: number } | null>(null);
  const lastTriggerTimeRef = useRef<number>(0);
  const safetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dataset = typeof document !== 'undefined' ? document.body.dataset : undefined;
  const isEnabled = props.enabled ?? (dataset?.headerVideo === 'true');
  const streamId = props.streamId ?? dataset?.streamId ?? 'chromecast';
  const streamUrl = props.streamUrl ?? dataset?.streamUrl ?? '';
  const controlUrl = props.controlUrl ?? dataset?.controlUrl ?? '';
  const remoteUrl = resolveRemoteUrl(props.remoteUrl, dataset?.remoteUrl);
  const streamType = props.type ?? dataset?.type ?? 'webrtc';
  const priority = props.priority ?? 'persistent';
  const controllable = props.controllable ?? true;
  const fetchFn = props.fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);

  const clearLoading = () => {
    if (safetyTimerRef.current !== null) {
      clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }
    setIsLoading(false);
  };

  if (video.mode === 'video' && isLoading) {
    setIsLoading(false);
  }

  // Clear safety timer when video switches to active video playback
  useEffect(() => {
    if (video.mode === 'video' && safetyTimerRef.current !== null) {
      clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }
  }, [video]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (safetyTimerRef.current !== null) {
        clearTimeout(safetyTimerRef.current);
      }
      if (errorTimerRef.current !== null) {
        clearTimeout(errorTimerRef.current);
      }
    };
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    startCoordRef.current = { x: e.clientX, y: e.clientY };
  };

  const triggerVideo = async (e?: ReactPointerEvent<HTMLButtonElement> | ReactMouseEvent<HTMLButtonElement>) => {
    if (isLoading) return;
    const now = Date.now();

    if (e && 'clientX' in e && startCoordRef.current) {
      const dist = Math.hypot(e.clientX - startCoordRef.current.x, e.clientY - startCoordRef.current.y);
      startCoordRef.current = null;
      if (dist >= 15) {
        lastTriggerTimeRef.current = now;
        return;
      }
    }
    startCoordRef.current = null;

    if (now - lastTriggerTimeRef.current < 350) return;
    lastTriggerTimeRef.current = now;

    if (video.mode === 'video') {
      if (typeof window !== 'undefined') {
        (window as unknown as { videoHUD?: { showHUD: () => void } }).videoHUD?.showHUD();
      }
      return;
    }

    setIsLoading(true);
    setHasError(false);

    if (safetyTimerRef.current !== null) {
      clearTimeout(safetyTimerRef.current);
    }
    safetyTimerRef.current = setTimeout(clearLoading, 4000);

    if (controlUrl && fetchFn) {
      fetchFn(controlUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: streamId, action: 'wake' }),
      }).catch((err: unknown) => {
        console.warn('[MirrormereDisplay] Header video wake failed:', err);
      });
    }

    if (remoteUrl && fetchFn) {
      fetchFn(`${remoteUrl}/key`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'wakeup' }),
      }).catch((err: unknown) => {
        console.warn('[MirrormereDisplay] Header video remote wake failed:', err);
      });
    }

    const payload: Record<string, unknown> = {
      id: streamId,
      stream_url: streamUrl,
      type: streamType,
      priority,
      controllable,
    };
    if (controlUrl) {
      payload.control_url = controlUrl;
    }

    try {
      if (fetchFn) {
        const resp = await fetchFn('api/video/trigger', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
      }
    } catch (err) {
      console.warn('[MirrormereDisplay] Header video trigger failed:', err);
      clearLoading();
      setHasError(true);
      if (errorTimerRef.current !== null) {
        clearTimeout(errorTimerRef.current);
      }
      errorTimerRef.current = setTimeout(() => {
        setHasError(false);
      }, 1500);
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    void triggerVideo(e);
  };

  const handleClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    void triggerVideo(e);
  };

  if (!isEnabled) {
    return null;
  }

  const btnClass = [
    'header-video-btn relative',
    isLoading ? 'loading pointer-events-none' : '',
    hasError ? 'error' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const iconWrapClass = buildVideoIconWrapClass(isLoading, hasError);

  return (
    <div className="header-video flex items-center" id="header-video">
      <Button
        id="header-video-btn"
        variant={hasError ? 'danger' : 'secondary'}
        size="md"
        iconOnly
        touchTarget
        className={btnClass}
        type="button"
        aria-label="Open Fullscreen Video"
        title="Open Fullscreen Video"
        data-stream-id={streamId || undefined}
        data-stream-url={streamUrl || undefined}
        data-control-url={controlUrl || undefined}
        data-remote-url={remoteUrl || undefined}
        data-type={streamType || undefined}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onClick={handleClick}
      >
        <span className={iconWrapClass}>
          <MaskIcon src={tvIconUrl} size={24} className="header-video-icon block" />
        </span>
        <span className={`absolute [html[data-visible="false"]_&]:[animation-play-state:paused] [.grid-pane:not(#grid-canvas)_&]:[animation-play-state:paused]${isLoading ? ' block' : ' hidden'}`}>
          <Spinner id="header-video-spinner" size="md" className="header-video-spinner" />
        </span>
      </Button>
    </div>
  );
}
