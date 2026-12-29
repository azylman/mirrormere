import './CastControlWidget.css';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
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
      className="cast-pill-strip"
      role="group"
      aria-label="Cast devices"
      data-prevent-screen-swipe=""
    >
      {devices.map((device) => {
        const isSelected = device.entity_id === activeEntityId;
        const dotState = statusDotClass(device.state);
        return (
          <button
            key={device.entity_id}
            type="button"
            className={`cast-pill${isSelected ? ' is-selected' : ''}`}
            data-entity-id={device.entity_id}
            data-device-state={device.state}
            aria-pressed={isSelected}
            aria-label={`${device.label} (${stateDisplayLabel(device.state)})`}
            onClick={() => { onSelect(device.entity_id); }}
          >
            <span className={`cast-status-dot is-${dotState}`} aria-hidden="true" />
            <span className="cast-pill-label">{device.label}</span>
          </button>
        );
      })}
    </div>
  );
});

function CastArtwork({ artworkUrl, isCurrentPane, broken, onError }: { artworkUrl: string | undefined; isCurrentPane: boolean; broken: boolean; onError: (url: string) => void }) {
  const [activated, setActivated] = useState(isCurrentPane);
  if (isCurrentPane && !activated) setActivated(true);
  if (!activated || artworkUrl === undefined || broken) {
    return <div className="cast-art-fallback" role="img" aria-label="No media artwork"><CastArtworkFallbackIcon /></div>;
  }
  return <img className="cast-art-img" src={artworkUrl} loading="eager" decoding="async" alt="" onError={() => { onError(artworkUrl); }} />;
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
    (targetDevice: CastDevice, event: ChangeEvent<HTMLInputElement>) => {
      const parsed = Number(event.target.value);
      if (!Number.isFinite(parsed)) return;
      const clamped = Math.max(0, Math.min(1, parsed));
      const entityId = targetDevice.entity_id;

      setVolumeDrafts((prev) => ({ ...prev, [entityId]: clamped }));

      const existingTimer = volumeTimersRef.current[entityId];
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      volumeTimersRef.current[entityId] = window.setTimeout(() => {
        delete volumeTimersRef.current[entityId];
        void sendAction(targetDevice, 'volume_set', { volume_level: clamped });
      }, VOLUME_DEBOUNCE_MS);
    },
    [sendAction],
  );

  const handleVolumeRelease = useCallback(
    (targetDevice: CastDevice) => {
      const draft = volumeDrafts[targetDevice.entity_id];
      if (draft === undefined) return;
      commitVolume(targetDevice, draft);
    },
    [volumeDrafts, commitVolume],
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
      <div className="widget-cast-control cast-state-view" data-widget-id={id}>
        <div className="cast-state-title" role="alert">Unable to load Cast Control.</div>
      </div>
    );
  }

  if (snapshot === null) {
    return (
      <div className="widget-cast-control cast-state-view" data-widget-id={id}>
        <div className="cast-state-title">Loading Cast Control...</div>
      </div>
    );
  }

  if (activeDevice === null) {
    return (
      <div className="widget-cast-control cast-state-view" data-widget-id={id}>
        <div className="cast-state-title">No cast devices configured.</div>
        {!snapshot.ws_connected ? (
          <div className="cast-state-sub">Waiting for connection...</div>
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

  return (
    <div className="widget-cast-control" data-widget-id={id}>
      <div className="cast-top-bar">
        <DevicePillStrip
          devices={orderedDevices}
          activeEntityId={activeDevice.entity_id}
          onSelect={handleSelectDevice}
        />
        {!snapshot.ws_connected ? (
          <span className="cast-offline-badge" role="status">Reconnecting</span>
        ) : null}
      </div>

      {actionError !== null ? (
        <div className="cast-action-error" role="alert">
          <span className="cast-action-error-text">{actionError}</span>
          <button
            type="button"
            className="cast-action-error-dismiss"
            aria-label="Dismiss error"
            onClick={() => { setActionError(null); }}
          >
            <CastCloseIcon />
          </button>
        </div>
      ) : null}

      <div className="cast-hero">
        <div className="cast-art-wrap">
          <CastArtwork artworkUrl={artUrl} isCurrentPane={isCurrentPane} broken={isArtworkBroken} onError={handleArtworkError} />
        </div>

        <div className="cast-meta">
          <div className="cast-title-row">
            <h2 className="cast-track-title">{displayTitle}</h2>
          </div>
          {displayArtist !== undefined ? (
            <div className="cast-track-artist">{displayArtist}</div>
          ) : null}
          <div className="cast-badges">
            {activeDevice.app_name !== undefined ? (
              <span className="cast-app-badge">{activeDevice.app_name}</span>
            ) : null}
            <span className={`cast-state-badge is-${statusDotClass(activeDevice.state)}`}>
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
        className="cast-controls"
        role="toolbar"
        aria-label="Playback controls"
        data-prevent-screen-swipe=""
      >
        <div className="cast-transport">
          <button
            type="button"
            className="cast-btn"
            aria-label="Previous track"
            disabled={isBusy || !supportsPrev}
            onClick={() => { void sendAction(activeDevice, 'media_previous_track'); }}
          >
            <CastPrevIcon />
          </button>
          <button
            type="button"
            className="cast-btn cast-btn-primary"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            disabled={isBusy || !supportsPlayPause}
            onClick={() => { void sendAction(activeDevice, 'media_play_pause'); }}
          >
            {isPlaying ? <CastPauseIcon /> : <CastPlayIcon />}
          </button>
          <button
            type="button"
            className="cast-btn"
            aria-label="Next track"
            disabled={isBusy || !supportsNext}
            onClick={() => { void sendAction(activeDevice, 'media_next_track'); }}
          >
            <CastNextIcon />
          </button>
          <button
            type="button"
            className="cast-btn"
            aria-label="Stop"
            disabled={isBusy || !supportsStop}
            onClick={() => { void sendAction(activeDevice, 'media_stop'); }}
          >
            <CastStopIcon />
          </button>
        </div>

        {supportsVolumeSet || supportsVolumeMute ? (
          <div className="cast-volume" data-prevent-screen-swipe="">
            {supportsVolumeMute ? (
              <button
                type="button"
                className={`cast-btn cast-btn-mute${isMuted ? ' is-muted' : ''}`}
                aria-label={isMuted ? 'Unmute' : 'Mute'}
                aria-pressed={isMuted}
                disabled={isBusy}
                onClick={() => { void sendAction(activeDevice, 'volume_mute', { is_volume_muted: !isMuted }); }}
              >
                {isMuted ? <CastMutedIcon /> : <CastVolumeIcon />}
              </button>
            ) : null}
            {supportsVolumeSet ? (
              hasVolumeLevel ? (
                <>
                  <input
                    type="range"
                    className="cast-volume-slider"
                    min={0}
                    max={1}
                    step={0.01}
                    value={volumeValue}
                    aria-label="Volume"
                    data-prevent-screen-swipe=""
                    onChange={(event) => { handleVolumeChange(activeDevice, event); }}
                    onPointerUp={() => { handleVolumeRelease(activeDevice); }}
                    onKeyUp={() => { handleVolumeRelease(activeDevice); }}
                  />
                  <span className="cast-volume-value">{volumePercent}%</span>
                </>
              ) : (
                <span className="cast-volume-unavailable">Vol —</span>
              )
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
});
