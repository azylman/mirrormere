import { Badge, type BadgeTone } from '@azylman/aerial-ui/badge';
import { Banner } from '@azylman/aerial-ui/banner';
import { Button } from '@azylman/aerial-ui/button';
import { IconButton } from '@azylman/aerial-ui/icon-button';
import { Slider } from '@azylman/aerial-ui/slider';
import { StatusDot, type StatusDotTone } from '@azylman/aerial-ui/status-dot';
import { Toggle } from '@azylman/aerial-ui/toggle';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIsCurrentPane } from '../../carousel/PaneContext';
import { useDocumentVisible } from '../../lifecycle/visibility';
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

const ROOT_CLS = 'widget-cast-control relative h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden bg-transparent font-sans text-ink [container-name:cast-widget] [container-type:size]';
const INNER_CLS = 'cast-inner box-border flex h-full min-h-0 w-full min-w-0 flex-1 select-none flex-col gap-3 px-4 py-3.5 cast-short-narrow:gap-1.5 cast-short-narrow:px-3 cast-short-narrow:py-2 cast-short-wide:gap-1.5 cast-short-wide:px-3 cast-short-wide:py-2';
const STATE_VIEW_CLS = `${ROOT_CLS} cast-state-view flex select-none flex-col items-center justify-center gap-1.5 px-3.5 py-3 text-center`;

const DOT_TONE: Readonly<Record<string, StatusDotTone>> = {
  playing: 'ok',
  paused: 'warn',
  off: 'neutral',
  unavailable: 'danger',
};

const BADGE_TONE: Readonly<Record<string, BadgeTone>> = {
  playing: 'ok',
  paused: 'warn',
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
    <svg className="h-1/3 w-1/3 max-h-16 max-w-16 min-h-8 min-w-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 16.1A5 5 0 0 1 5.9 20" />
      <path d="M2 12.05A9 9 0 0 1 9.95 20" />
      <path d="M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6" />
      <line x1="2" y1="20" x2="2.01" y2="20" strokeWidth="2.5" />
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
  const isVisible = useDocumentVisible();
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
          <Toggle
            type="button"
            key={device.entity_id}
            variant="pill"
            size="sm"
            touchTarget
            pressed={isSelected}
            className={`cast-pill min-w-0 shrink-0${isSelected ? ' is-selected' : ''}`}
            data-entity-id={device.entity_id}
            data-device-state={device.state}
            aria-label={`${device.label} (${stateDisplayLabel(device.state)})`}
            onClick={() => { onSelect(device.entity_id); }}
          >
            <StatusDot
              tone={DOT_TONE[dotState] ?? 'neutral'}
              size="sm"
              pulse={dotState === 'playing' && isVisible}
              className={`cast-status-dot is-${dotState}`}
            />
            <span className="cast-pill-label max-w-[150px] overflow-hidden text-ellipsis">{device.label}</span>
          </Toggle>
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
        <Banner tone="danger" size="sm" role="alert" className="cast-state-title w-auto">
          Unable to load Cast Control.
        </Banner>
      </div>
    );
  }

  if (snapshot === null) {
    return (
      <div className={STATE_VIEW_CLS} data-widget-id={id}>
        <div className="cast-state-title text-base font-bold text-ink">Loading Cast Control...</div>
      </div>
    );
  }

  if (activeDevice === null) {
    return (
      <div className={STATE_VIEW_CLS} data-widget-id={id}>
        <div className="cast-state-title text-base font-bold text-ink">No cast devices configured.</div>
        {!snapshot.ws_connected ? (
          <div className="cast-state-sub text-sm text-ink-muted">Waiting for connection...</div>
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
          <Badge tone="warn" size="xs" role="status" className="cast-offline-badge shrink-0">Reconnecting</Badge>
        ) : null}
      </div>

      {actionError !== null ? (
        <Banner
          tone="danger"
          size="sm"
          role="alert"
          dismissLabel="Dismiss error"
          onDismiss={() => { setActionError(null); }}
          className="cast-action-error shrink-0 items-center"
        >
          <span className="cast-action-error-text block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{actionError}</span>
        </Banner>
      ) : null}

      <div className="cast-body cast-hero flex min-h-0 min-w-0 flex-1 flex-col gap-3 cast-wide:flex-row cast-wide:items-stretch cast-wide:gap-5 cast-wide:[container-name:cast-body] cast-wide:[container-type:size] cast-short-narrow:justify-center cast-short-narrow:gap-1.5 cast-short-wide:gap-3">
        <div className="cast-art-stage flex min-h-[72px] min-w-0 flex-1 items-center justify-center overflow-hidden [container-name:cast-art-stage] [container-type:size] cast-wide:min-h-0 cast-wide:flex-none cast-wide:justify-start cast-wide:overflow-visible cast-wide:[container-type:normal] cast-short-narrow:hidden">
          <div className="cast-art-wrap flex h-[min(100cqw,100cqh)] w-[min(100cqw,100cqh)] shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-surface-muted cast-wide:h-[min(100cqh,46cqw)] cast-wide:w-[min(100cqh,46cqw)] cast-wide:self-center">
            <CastArtwork artworkUrl={artUrl} isCurrentPane={isCurrentPane} broken={isArtworkBroken} onError={handleArtworkError} />
          </div>
        </div>

        <div className="cast-content flex min-h-0 min-w-0 flex-none flex-col gap-2.5 cast-wide:flex-1 cast-wide:justify-between cast-wide:gap-3 cast-short-narrow:gap-1.5 cast-short-wide:justify-center cast-short-wide:gap-1.5">
          <div className="cast-meta flex min-w-0 flex-col items-center gap-1 text-center cast-wide:items-start cast-wide:text-left cast-short-narrow:flex-row cast-short-narrow:items-baseline cast-short-narrow:gap-2 cast-short-wide:flex-row cast-short-wide:items-baseline cast-short-wide:gap-2">
            <div className="cast-title-row flex min-w-0 max-w-full items-center cast-short-narrow:flex-[0_1_auto] cast-short-wide:flex-[0_1_auto]">
              <h2 className="cast-track-title m-0 overflow-hidden text-ellipsis whitespace-nowrap text-lg font-extrabold leading-tight text-ink cast-wide:text-2xl cast-short-narrow:text-base cast-short-wide:text-base">{displayTitle}</h2>
            </div>
            {displayArtist !== undefined ? (
              <div className="cast-track-artist max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-sm font-semibold text-ink-muted cast-wide:text-base cast-short-narrow:min-w-0 cast-short-narrow:flex-[0_1_auto] cast-short-narrow:text-xs cast-short-wide:min-w-0 cast-short-wide:flex-[0_1_auto] cast-short-wide:text-xs">{displayArtist}</div>
            ) : null}
            <div className="cast-badges mt-0.5 flex min-w-0 items-center justify-center gap-1.5 cast-wide:justify-start cast-short-narrow:hidden cast-short-wide:hidden">
              {activeDevice.app_name !== undefined ? (
                <Badge tone="neutral" size="xs" className="cast-app-badge max-w-[160px] overflow-hidden">
                  <span className="overflow-hidden text-ellipsis whitespace-nowrap">{activeDevice.app_name}</span>
                </Badge>
              ) : null}
              <Badge tone={BADGE_TONE[dotState] ?? 'neutral'} size="xs" className={`cast-state-badge is-${dotState} max-w-[160px] overflow-hidden`}>
                <span className="overflow-hidden text-ellipsis whitespace-nowrap">{stateDisplayLabel(activeDevice.state)}</span>
              </Badge>
            </div>
          </div>

          <div className="cast-bottom flex min-w-0 w-full shrink-0 flex-col gap-2.5 cast-wide:mt-auto cast-short-narrow:gap-1 cast-short-wide:gap-1">
            <CastProgressBar
              state={activeDevice.state}
              mediaDuration={activeDevice.media_duration}
              mediaPosition={activeDevice.media_position}
              mediaPositionUpdatedAt={activeDevice.media_position_updated_at}
            />

            <div
              className="cast-controls flex w-full shrink-0 flex-col items-center gap-2.5 cast-xl:flex-row cast-xl:justify-center cast-xl:gap-5 cast-short-narrow:gap-y-1 cast-short-wide:gap-y-1"
              role="toolbar"
              aria-label="Playback controls"
              data-prevent-screen-swipe=""
            >
              <div className="cast-transport flex items-center justify-center gap-3">
                <IconButton type="button" variant="secondary" size="touch" className="cast-btn" aria-label="Previous track" disabled={isBusy || !supportsPrev} onClick={() => { void sendAction(activeDevice, 'media_previous_track'); }}>
                  <CastPrevIcon />
                </IconButton>
                <Button type="button" variant="primary" size="touch" className="cast-btn cast-btn-primary" aria-label={isPlaying ? 'Pause' : 'Play'} disabled={isBusy || !supportsPlayPause} onClick={() => { void sendAction(activeDevice, 'media_play_pause'); }}>
                  {isPlaying ? <CastPauseIcon /> : <CastPlayIcon />}
                </Button>
                <IconButton type="button" variant="secondary" size="touch" className="cast-btn" aria-label="Next track" disabled={isBusy || !supportsNext} onClick={() => { void sendAction(activeDevice, 'media_next_track'); }}>
                  <CastNextIcon />
                </IconButton>
                <IconButton type="button" variant="secondary" size="touch" className="cast-btn" aria-label="Stop" disabled={isBusy || !supportsStop} onClick={() => { void sendAction(activeDevice, 'media_stop'); }}>
                  <CastStopIcon />
                </IconButton>
              </div>

              {supportsVolumeSet || supportsVolumeMute ? (
                <div className="cast-volume flex w-full min-w-0 items-center gap-2 cast-xl:w-auto cast-xl:max-w-[240px] cast-xl:flex-[1_1_160px]" data-prevent-screen-swipe="">
                  {supportsVolumeMute ? (
                    <Toggle type="button" variant="pill" size="touch" pressed={isMuted} className={`cast-btn cast-btn-mute${isMuted ? ' is-muted' : ''}`} aria-label={isMuted ? 'Unmute' : 'Mute'} disabled={isBusy} onClick={() => { void sendAction(activeDevice, 'volume_mute', { is_volume_muted: !isMuted }); }}>
                      {isMuted ? <CastMutedIcon /> : <CastVolumeIcon />}
                    </Toggle>
                  ) : null}
                  {supportsVolumeSet ? (
                    hasVolumeLevel ? (
                      <>
                        <Slider.Root className="cast-volume-slider min-w-[80px] flex-1 cursor-pointer touch-none justify-center" size="touch" min={0} max={1} step={0.01} value={volumeValue} data-prevent-screen-swipe="" onValueChange={(v) => { handleVolumeChange(activeDevice, v); }} onValueCommitted={(v) => { handleVolumeCommit(activeDevice, v); }}>
                          <Slider.Control><Slider.Track><Slider.Indicator /><Slider.Thumb aria-label="Volume" /></Slider.Track></Slider.Control>
                        </Slider.Root>
                        <span className="cast-volume-value min-w-[36px] text-right text-xs font-bold tabular-nums text-ink-muted">{volumePercent}%</span>
                      </>
                    ) : (
                      <span className="cast-volume-unavailable text-xs font-semibold text-ink-muted">Vol —</span>
                    )
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
});
