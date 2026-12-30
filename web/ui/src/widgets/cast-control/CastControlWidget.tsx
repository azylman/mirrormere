import { Button } from '@azylman/aerial-ui/button';
import { IconButton } from '@azylman/aerial-ui/icon-button';
import { Slider } from '@azylman/aerial-ui/slider';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIsCurrentPane } from '../../carousel/PaneContext';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import { CastProgressBar } from './CastProgressBar';
import {
  MediaPlayerEntityFeature,
  applyOptimisticCastAction,
  dispatchCastAction,
  parseCastControlSnapshot,
  resolveActiveEntity,
  sortDevicesActiveFirst,
  stateDisplayLabel,
  statusDotClass,
  supportsCastFeature,
  type CastControlService,
  type CastDevice,
} from './castControlTypes';

const VOLUME_DEBOUNCE_MS = 150;
const ACTION_ERROR_TIMEOUT_MS = 8000;

const ROOT_CLS = 'widget-cast-control @container relative h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden bg-transparent font-sans text-ink';
const INNER_CLS = 'box-border flex h-full min-h-0 w-full min-w-0 flex-1 select-none flex-col justify-between gap-2.5 px-3.5 py-3 @min-[480px]:gap-3.5 @min-[480px]:px-5 @min-[480px]:py-4';
const STATE_VIEW_CLS = `${ROOT_CLS} cast-state-view flex select-none flex-col items-center justify-center gap-1.5 px-3.5 py-3 text-center`;
const CTRL_BTN_CLS = "cast-btn relative inline-flex h-11 min-h-0! w-11 min-w-0! shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-full! border-0 bg-ink/8 text-ink transition-[background-color,color,transform,opacity] duration-150 ease-out before:absolute before:-inset-0.5 before:content-[''] hover:not-disabled:bg-ink/14 active:not-disabled:scale-93 disabled:cursor-default disabled:opacity-50 motion-reduce:transition-none dark:bg-white/10 dark:hover:not-disabled:bg-white/18";

const DOT_CLS: Readonly<Record<string, string>> = {
  playing: 'bg-ok animate-pulse in-data-[visible=false]:[animation-play-state:paused] motion-reduce:animate-none',
  paused: 'bg-warn',
  off: 'bg-ink-muted/60',
  unavailable: 'bg-danger',
};

const BADGE_CLS: Readonly<Record<string, string>> = {
  playing: 'bg-ok-soft text-ok',
  paused: 'bg-warn-soft text-warn',
};

function CastPrevIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <rect x="5" y="5" width="2.2" height="14" rx="0.6" />
      <polygon points="19 5 8.5 12 19 19" />
    </svg>
  );
}

function CastPlayIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <polygon points="6.5 4 20 12 6.5 20" />
    </svg>
  );
}

function CastPauseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <rect x="6" y="4" width="4.2" height="16" rx="1" />
      <rect x="13.8" y="4" width="4.2" height="16" rx="1" />
    </svg>
  );
}

function CastNextIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <polygon points="5 5 15.5 12 5 19" />
      <rect x="16.8" y="5" width="2.2" height="14" rx="0.6" />
    </svg>
  );
}

function CastStopIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
      <rect x="5.5" y="5.5" width="13" height="13" rx="1.8" />
    </svg>
  );
}

function CastVolumeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M19 5a10 10 0 0 1 0 14" />
    </svg>
  );
}

function CastMutedIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" />
      <line x1="22" y1="9" x2="16" y2="15" />
      <line x1="16" y1="9" x2="22" y2="15" />
    </svg>
  );
}

function CastArtworkFallbackIcon() {
  return (
    <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 16.1A5 5 0 0 1 5.9 20" />
      <path d="M2 12.05A9 9 0 0 1 9.95 20" />
      <path d="M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6" />
      <line x1="2" y1="20" x2="2.01" y2="20" strokeWidth="2.5" />
    </svg>
  );
}

function CastCloseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <line x1="6" y1="6" x2="18" y2="18" />
      <line x1="18" y1="6" x2="6" y2="18" />
    </svg>
  );
}

interface DevicePillStripProps {
  devices: readonly CastDevice[];
  activeEntityId: string;
  onSelect: (entityId: string) => void;
}

const DevicePillStrip = memo(function DevicePillStrip({
  devices,
  activeEntityId,
  onSelect,
}: DevicePillStripProps) {
  return (
    <div
      className="cast-pill-strip flex min-w-0 flex-1 touch-pan-x items-center gap-1.5 overflow-x-auto overscroll-contain py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      role="group"
      aria-label="Cast devices"
      data-prevent-screen-swipe=""
    >
      {devices.map((device) => {
        const isSelected = device.entity_id === activeEntityId;
        const dotState = statusDotClass(device.state);
        return (
          <Button
            key={device.entity_id}
            variant="ghost"
            className={`cast-pill inline-flex h-auto min-h-9! min-w-0! shrink-0 cursor-pointer touch-manipulation items-center gap-1.5 whitespace-nowrap rounded-full! border px-3 py-1.5 font-sans text-[0.82rem] font-bold transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-96 motion-reduce:transition-none ${isSelected ? 'is-selected border-danger/35 bg-danger-soft text-danger' : 'border-border bg-surface-elevated text-ink'}`}
            data-entity-id={device.entity_id}
            data-device-state={device.state}
            aria-pressed={isSelected}
            aria-label={`${device.label} (${stateDisplayLabel(device.state)})`}
            onClick={() => { onSelect(device.entity_id); }}
          >
            <span className={`cast-status-dot is-${dotState} h-2 w-2 shrink-0 rounded-full ${DOT_CLS[dotState] ?? 'bg-ink-muted'}`} aria-hidden="true" />
            <span className="cast-pill-label max-w-[150px] overflow-hidden text-ellipsis">{device.label}</span>
          </Button>
        );
      })}
    </div>
  );
});

function CastArtwork({ artworkUrl, isCurrentPane, broken, onError }: { artworkUrl: string | undefined; isCurrentPane: boolean; broken: boolean; onError: (url: string) => void }) {
  const [activated, setActivated] = useState(isCurrentPane);
  if (isCurrentPane && !activated) setActivated(true);
  if (!activated || artworkUrl === undefined || broken) {
    return <div className="cast-art-fallback flex h-full w-full items-center justify-center text-ink-muted" role="img" aria-label="No media artwork"><CastArtworkFallbackIcon /></div>;
  }
  return <img className="cast-art-img block h-full w-full object-cover" src={artworkUrl} loading="eager" decoding="async" alt="" onError={() => { onError(artworkUrl); }} />;
}

export const CastControlWidget = memo(function CastControlWidget({ id }: WidgetComponentProps) {
  const entry = useWidget(id);
  const isCurrentPane = useIsCurrentPane();
  const snapshot = useMemo(() => parseCastControlSnapshot(entry.data), [entry.data]);

  const [pinnedEntityId, setPinnedEntityId] = useState<string | null>(null);
  const [prevData, setPrevData] = useState<unknown>(entry.data);
  const [overrides, setOverrides] = useState<Record<string, CastDevice>>({});
  const [inFlight, setInFlight] = useState<Record<string, boolean>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [brokenArtworkUrls, setBrokenArtworkUrls] = useState<Record<string, boolean>>({});
  const [volumeDrafts, setVolumeDrafts] = useState<Record<string, number>>({});

  const volumeTimersRef = useRef<Record<string, number>>({});
  const mountedRef = useRef(true);

  if (entry.data !== prevData) {
    setPrevData(entry.data);
    setOverrides({});
    setVolumeDrafts({});
  }

  useEffect(() => {
    mountedRef.current = true;
    const timers = volumeTimersRef.current;
    return () => {
      mountedRef.current = false;
      for (const timerId of Object.values(timers)) {
        window.clearTimeout(timerId);
      }
    };
  }, []);

  useEffect(() => {
    if (actionError === null) return;
    const timerId = window.setTimeout(() => { setActionError(null); }, ACTION_ERROR_TIMEOUT_MS);
    return () => { window.clearTimeout(timerId); };
  }, [actionError]);

  const effectiveDevices = useMemo(() => {
    if (snapshot === null) return [];
    return snapshot.devices.map((device) => overrides[device.entity_id] ?? device);
  }, [snapshot, overrides]);

  const orderedDevices = useMemo(() => sortDevicesActiveFirst(effectiveDevices), [effectiveDevices]);

  const activeDevice = useMemo(
    () => resolveActiveEntity(effectiveDevices, pinnedEntityId, snapshot?.default_entity),
    [effectiveDevices, pinnedEntityId, snapshot?.default_entity],
  );

  const sendAction = useCallback(
    async (
      targetDevice: CastDevice,
      service: CastControlService,
      serviceData?: Record<string, unknown>,
    ) => {
      const entityId = targetDevice.entity_id;
      setPinnedEntityId(entityId);
      setActionError(null);
      setInFlight((prev) => ({ ...prev, [entityId]: true }));
      setOverrides((prev) => ({
        ...prev,
        [entityId]: applyOptimisticCastAction(prev[entityId] ?? targetDevice, service, serviceData),
      }));

      try {
        await dispatchCastAction(id, entityId, service, serviceData);
      } catch (err) {
        if (!mountedRef.current) return;
        setOverrides((prev) => {
          const next = { ...prev };
          delete next[entityId];
          return next;
        });
        setActionError(err instanceof Error ? err.message : 'Unable to control device.');
      } finally {
        if (mountedRef.current) {
          setInFlight((prev) => {
            const next = { ...prev };
            delete next[entityId];
            return next;
          });
        }
      }
    },
    [id],
  );

  const commitVolume = useCallback(
    (targetDevice: CastDevice, level: number) => {
      const entityId = targetDevice.entity_id;
      const existingTimer = volumeTimersRef.current[entityId];
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        delete volumeTimersRef.current[entityId];
      }
      void sendAction(targetDevice, 'volume_set', { volume_level: level });
    },
    [sendAction],
  );

  const handleVolumeChange = useCallback(
    (targetDevice: CastDevice, rawValue: number) => {
      if (!Number.isFinite(rawValue)) return;
      const clamped = Math.max(0, Math.min(1, rawValue));
      const entityId = targetDevice.entity_id;
      setVolumeDrafts((prev) => ({ ...prev, [entityId]: clamped }));
      const existingTimer = volumeTimersRef.current[entityId];
      if (existingTimer !== undefined) window.clearTimeout(existingTimer);
      volumeTimersRef.current[entityId] = window.setTimeout(() => {
        delete volumeTimersRef.current[entityId];
        void sendAction(targetDevice, 'volume_set', { volume_level: clamped });
      }, VOLUME_DEBOUNCE_MS);
    },
    [sendAction],
  );

  const handleVolumeCommit = useCallback(
    (targetDevice: CastDevice, rawValue: number) => {
      if (!Number.isFinite(rawValue)) return;
      commitVolume(targetDevice, Math.max(0, Math.min(1, rawValue)));
    },
    [commitVolume],
  );

  const handleSelectDevice = useCallback((entityId: string) => {
    setPinnedEntityId(entityId);
    setActionError(null);
  }, []);

  const handleArtworkError = useCallback((url: string) => {
    setBrokenArtworkUrls((prev) => ({ ...prev, [url]: true }));
  }, []);

  if (entry.state === 'error') {
    return (
      <div className={STATE_VIEW_CLS} data-widget-id={id}>
        <div className="cast-state-title text-[0.95rem] font-bold text-ink" role="alert">Unable to load Cast Control.</div>
      </div>
    );
  }

  if (snapshot === null) {
    return (
      <div className={STATE_VIEW_CLS} data-widget-id={id}>
        <div className="cast-state-title text-[0.95rem] font-bold text-ink">Loading Cast Control...</div>
      </div>
    );
  }

  if (activeDevice === null) {
    return (
      <div className={STATE_VIEW_CLS} data-widget-id={id}>
        <div className="cast-state-title text-[0.95rem] font-bold text-ink">No cast devices configured.</div>
        {!snapshot.ws_connected ? (
          <div className="cast-state-sub text-[0.82rem] text-ink-muted">Waiting for connection...</div>
        ) : null}
      </div>
    );
  }

  const isPlaying = activeDevice.state === 'playing';
  const isMuted = activeDevice.is_volume_muted === true;
  const isBusy = inFlight[activeDevice.entity_id] === true;
  const artUrl = activeDevice.artwork_url;
  const isArtworkBroken = artUrl !== undefined && brokenArtworkUrls[artUrl] === true;
  const displayTitle = activeDevice.media_title ?? stateDisplayLabel(activeDevice.state);
  const displayArtist = activeDevice.media_artist ?? (activeDevice.media_title !== undefined ? activeDevice.label : undefined);
  const hasVolumeLevel = activeDevice.volume_level !== undefined;
  const volumeValue = volumeDrafts[activeDevice.entity_id] ?? activeDevice.volume_level ?? 0;
  const volumePercent = Math.round(volumeValue * 100);
  const supportsPrev = supportsCastFeature(activeDevice, MediaPlayerEntityFeature.PREVIOUS_TRACK);
  const supportsPlayPause = supportsCastFeature(activeDevice, isPlaying ? MediaPlayerEntityFeature.PAUSE : MediaPlayerEntityFeature.PLAY);
  const supportsNext = supportsCastFeature(activeDevice, MediaPlayerEntityFeature.NEXT_TRACK);
  const supportsStop = supportsCastFeature(activeDevice, MediaPlayerEntityFeature.STOP);
  const supportsVolumeSet = supportsCastFeature(activeDevice, MediaPlayerEntityFeature.VOLUME_SET);
  const supportsVolumeMute = supportsCastFeature(activeDevice, MediaPlayerEntityFeature.VOLUME_MUTE);

  const dotState = statusDotClass(activeDevice.state);

  return (
    <div className={ROOT_CLS} data-widget-id={id}>
      <div className={INNER_CLS}>
      <div className="cast-top-bar flex min-w-0 shrink-0 items-center gap-2">
        <DevicePillStrip
          devices={orderedDevices}
          activeEntityId={activeDevice.entity_id}
          onSelect={handleSelectDevice}
        />
        {!snapshot.ws_connected ? (
          <span className="cast-offline-badge shrink-0 rounded-full bg-warn-soft px-2 py-1 text-[0.72rem] font-bold text-warn" role="status">Reconnecting</span>
        ) : null}
      </div>

      {actionError !== null ? (
        <div className="cast-action-error flex shrink-0 items-center justify-between gap-2 rounded-[10px] border border-danger/35 bg-danger-soft px-2.5 py-1.5 text-[0.78rem] font-semibold text-danger" role="alert">
          <span className="cast-action-error-text min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{actionError}</span>
          <IconButton
            variant="ghost"
            className="cast-action-error-dismiss relative inline-flex h-7 min-h-0! w-7 min-w-0! shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-full! border-0 bg-transparent text-danger before:absolute before:-inset-2.5 before:content-['']"
            aria-label="Dismiss error"
            onClick={() => { setActionError(null); }}
          >
            <CastCloseIcon />
          </IconButton>
        </div>
      ) : null}

      <div className="cast-hero flex min-h-0 min-w-0 flex-1 items-center gap-3.5">
        <div className="cast-art-wrap flex h-[76px] w-[76px] shrink-0 items-center justify-center overflow-hidden rounded-[14px] bg-ink/8 @min-[480px]:h-[104px] @min-[480px]:w-[104px] @min-[480px]:rounded-2xl dark:bg-white/8">
          <CastArtwork artworkUrl={artUrl} isCurrentPane={isCurrentPane} broken={isArtworkBroken} onError={handleArtworkError} />
        </div>

        <div className="cast-meta flex min-w-0 flex-1 flex-col justify-center gap-1">
          <div className="cast-title-row flex min-w-0 items-center">
            <h2 className="cast-track-title m-0 overflow-hidden text-ellipsis whitespace-nowrap text-[1.05rem] font-extrabold leading-[1.2] text-ink @min-[480px]:text-[1.24rem]">{displayTitle}</h2>
          </div>
          {displayArtist !== undefined ? (
            <div className="cast-track-artist overflow-hidden text-ellipsis whitespace-nowrap text-[0.85rem] font-semibold text-ink-muted @min-[480px]:text-[0.94rem]">{displayArtist}</div>
          ) : null}
          <div className="cast-badges mt-0.5 flex min-w-0 items-center gap-1.5">
            {activeDevice.app_name !== undefined ? (
              <span className="cast-app-badge inline-flex max-w-[140px] items-center overflow-hidden text-ellipsis whitespace-nowrap rounded-full bg-ink/8 px-2 py-0.5 text-[0.72rem] font-bold text-ink-muted dark:bg-white/12">{activeDevice.app_name}</span>
            ) : null}
            <span className={`cast-state-badge is-${dotState} inline-flex max-w-[140px] items-center overflow-hidden text-ellipsis whitespace-nowrap rounded-full px-2 py-0.5 text-[0.72rem] font-bold ${BADGE_CLS[dotState] ?? 'bg-ink/8 text-ink-muted dark:bg-white/12'}`}>
              {stateDisplayLabel(activeDevice.state)}
            </span>
          </div>
          <CastProgressBar
            state={activeDevice.state}
            mediaDuration={activeDevice.media_duration}
            mediaPosition={activeDevice.media_position}
            mediaPositionUpdatedAt={activeDevice.media_position_updated_at}
          />
        </div>
      </div>

      <div
        className="cast-controls flex shrink-0 flex-col gap-2 @min-[480px]:flex-row @min-[480px]:items-center @min-[480px]:justify-between @min-[480px]:gap-4"
        role="toolbar"
        aria-label="Playback controls"
        data-prevent-screen-swipe=""
      >
        <div className="cast-transport flex items-center justify-center gap-2.5">
          <IconButton variant="ghost" className={CTRL_BTN_CLS} aria-label="Previous track" disabled={isBusy || !supportsPrev} onClick={() => { void sendAction(activeDevice, 'media_previous_track'); }}>
            <CastPrevIcon />
          </IconButton>
          <IconButton variant="ghost" className="cast-btn cast-btn-primary relative inline-flex h-[50px] min-h-0! w-[50px] min-w-0! shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-full! border-0 bg-accent-solid text-accent-fg transition-[background-color,color,transform,opacity] duration-150 ease-out hover:not-disabled:bg-accent-solid-hover active:not-disabled:scale-93 disabled:cursor-default disabled:opacity-50 motion-reduce:transition-none" aria-label={isPlaying ? 'Pause' : 'Play'} disabled={isBusy || !supportsPlayPause} onClick={() => { void sendAction(activeDevice, 'media_play_pause'); }}>
            {isPlaying ? <CastPauseIcon /> : <CastPlayIcon />}
          </IconButton>
          <IconButton variant="ghost" className={CTRL_BTN_CLS} aria-label="Next track" disabled={isBusy || !supportsNext} onClick={() => { void sendAction(activeDevice, 'media_next_track'); }}>
            <CastNextIcon />
          </IconButton>
          <IconButton variant="ghost" className={CTRL_BTN_CLS} aria-label="Stop" disabled={isBusy || !supportsStop} onClick={() => { void sendAction(activeDevice, 'media_stop'); }}>
            <CastStopIcon />
          </IconButton>
        </div>

        {supportsVolumeSet || supportsVolumeMute ? (
          <div className="cast-volume flex min-w-0 items-center gap-2 @min-[480px]:max-w-[240px] @min-[480px]:flex-1" data-prevent-screen-swipe="">
            {supportsVolumeMute ? (
              <IconButton variant="ghost" className={`cast-btn cast-btn-mute relative inline-flex h-[38px] min-h-0! w-[38px] min-w-0! shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-full! border-0 transition-[background-color,color,transform,opacity] duration-150 ease-out before:absolute before:-inset-[5px] before:content-[''] active:not-disabled:scale-93 disabled:cursor-default disabled:opacity-50 motion-reduce:transition-none ${isMuted ? 'is-muted bg-danger-soft text-danger' : 'bg-ink/8 text-ink hover:not-disabled:bg-ink/14 dark:bg-white/10 dark:hover:not-disabled:bg-white/18'}`} aria-label={isMuted ? 'Unmute' : 'Mute'} aria-pressed={isMuted} disabled={isBusy} onClick={() => { void sendAction(activeDevice, 'volume_mute', { is_volume_muted: !isMuted }); }}>
                {isMuted ? <CastMutedIcon /> : <CastVolumeIcon />}
              </IconButton>
            ) : null}
            {supportsVolumeSet ? (
              hasVolumeLevel ? (
                <>
                  <Slider.Root className="cast-volume-slider h-auto min-w-[80px] flex-1 cursor-pointer touch-none justify-center" size="touch" min={0} max={1} step={0.01} value={volumeValue} data-prevent-screen-swipe="" onValueChange={(v) => { handleVolumeChange(activeDevice, v); }} onValueCommitted={(v) => { handleVolumeCommit(activeDevice, v); }}>
                    <Slider.Control><Slider.Track><Slider.Indicator /><Slider.Thumb aria-label="Volume" /></Slider.Track></Slider.Control>
                  </Slider.Root>
                  <span className="cast-volume-value min-w-[36px] text-right text-[0.78rem] font-bold tabular-nums text-ink-muted">{volumePercent}%</span>
                </>
              ) : (
                <span className="cast-volume-unavailable text-[0.76rem] font-semibold text-ink-muted">Vol —</span>
              )
            ) : null}
          </div>
        ) : null}
      </div>
      </div>
    </div>
  );
});
