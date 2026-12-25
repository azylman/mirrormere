export interface CastDevice {
  entity_id: string;
  label: string;
  state: string;
  media_title?: string | undefined;
  media_artist?: string | undefined;
  media_album?: string | undefined;
  app_name?: string | undefined;
  artwork_url?: string | undefined;
  volume_level?: number | undefined;
  is_volume_muted?: boolean | undefined;
  media_duration?: number | undefined;
  media_position?: number | undefined;
  media_position_updated_at?: string | undefined;
  supported_features?: number | undefined;
}

export interface CastControlSnapshot {
  title: string;
  default_entity?: string | undefined;
  ws_connected: boolean;
  last_updated: string;
  devices: CastDevice[];
}

export type CastControlService =
  | 'media_play_pause'
  | 'media_play'
  | 'media_pause'
  | 'media_stop'
  | 'media_next_track'
  | 'media_previous_track'
  | 'volume_set'
  | 'volume_mute'
  | 'volume_up'
  | 'volume_down'
  | 'turn_on'
  | 'turn_off';

const STATE_PRIORITY: Readonly<Record<string, number>> = {
  playing: 0,
  buffering: 1,
  paused: 2,
  idle: 3,
  on: 4,
  standby: 5,
  off: 6,
  unavailable: 7,
  unknown: 7,
};

const VOLUME_STEP = 0.05;

/** Home Assistant MediaPlayerEntityFeature bitmask flags used to gate controls. */
export const MediaPlayerEntityFeature = {
  PAUSE: 1,
  VOLUME_SET: 4,
  VOLUME_MUTE: 8,
  PREVIOUS_TRACK: 16,
  NEXT_TRACK: 32,
  STOP: 4096,
  PLAY: 16384,
} as const;

/** Return whether a device supports a MediaPlayerEntityFeature bit (permissive if omitted). */
export function supportsCastFeature(device: CastDevice, featureBit: number): boolean {
  if (device.supported_features === undefined) return true;
  return (device.supported_features & featureBit) !== 0;
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function extractEmbeddedMessage(text: string): string | undefined {
  const end = text.lastIndexOf('}');
  if (end === -1) return undefined;
  let start = text.indexOf('{');
  while (start !== -1 && start < end) {
    const parsed = tryParseJson(text.slice(start, end + 1));
    if (isRecord(parsed)) {
      const message = readOptionalString(parsed, 'message');
      if (message !== undefined) return message;
    }
    start = text.indexOf('{', start + 1);
  }
  return undefined;
}

/** Format a failed widget action response into a clean, user-facing error message. */
export function formatCastActionError(status: number, bodyText: string): string {
  const trimmed = bodyText.trim();
  if (trimmed === '') return `Action failed (HTTP ${status})`;

  const parsed = tryParseJson(trimmed);
  if (isRecord(parsed)) {
    const envelope = readOptionalString(parsed, 'error') ?? readOptionalString(parsed, 'message');
    if (envelope === undefined) return `Action failed (HTTP ${status})`;
    const detail = extractEmbeddedMessage(envelope) ?? envelope;
    return `Action failed (HTTP ${status}): ${detail}`;
  }

  const embedded = extractEmbeddedMessage(trimmed);
  return `Action failed (HTTP ${status}): ${embedded ?? trimmed}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function readOptionalFiniteNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === 'boolean' ? value : undefined;
}

function readSafeRelativeArtworkUrl(record: Record<string, unknown>): string | undefined {
  const raw = readOptionalString(record, 'artwork_url');
  if (raw === undefined) return undefined;
  if (raw.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return undefined;
  return raw;
}

function fallbackLabel(entityId: string): string {
  const parts = entityId.split('.');
  const suffix = parts.length > 1 ? parts.slice(1).join('.') : entityId;
  return suffix.replace(/_/g, ' ');
}

function clampUnit(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function parseCastDevice(raw: unknown): CastDevice | null {
  if (!isRecord(raw)) return null;
  const entityId = readOptionalString(raw, 'entity_id');
  if (entityId === undefined) return null;
  const state = readOptionalString(raw, 'state') ?? 'unknown';
  const label = readOptionalString(raw, 'label') ?? fallbackLabel(entityId);

  const device: CastDevice = { entity_id: entityId, label, state };

  const mediaTitle = readOptionalString(raw, 'media_title');
  if (mediaTitle !== undefined) device.media_title = mediaTitle;

  const mediaArtist = readOptionalString(raw, 'media_artist');
  if (mediaArtist !== undefined) device.media_artist = mediaArtist;

  const mediaAlbum = readOptionalString(raw, 'media_album');
  if (mediaAlbum !== undefined) device.media_album = mediaAlbum;

  const appName = readOptionalString(raw, 'app_name');
  if (appName !== undefined) device.app_name = appName;

  const artworkUrl = readSafeRelativeArtworkUrl(raw);
  if (artworkUrl !== undefined) device.artwork_url = artworkUrl;

  const volumeLevel = readOptionalFiniteNumber(raw, 'volume_level');
  if (volumeLevel !== undefined) device.volume_level = clampUnit(volumeLevel);

  const isVolumeMuted = readOptionalBoolean(raw, 'is_volume_muted');
  if (isVolumeMuted !== undefined) device.is_volume_muted = isVolumeMuted;

  const mediaDuration = readOptionalFiniteNumber(raw, 'media_duration');
  if (mediaDuration !== undefined) device.media_duration = mediaDuration;

  const mediaPosition = readOptionalFiniteNumber(raw, 'media_position');
  if (mediaPosition !== undefined) device.media_position = mediaPosition;

  const mediaPositionUpdatedAt = readOptionalString(raw, 'media_position_updated_at');
  if (mediaPositionUpdatedAt !== undefined) device.media_position_updated_at = mediaPositionUpdatedAt;

  const supportedFeatures = readOptionalFiniteNumber(raw, 'supported_features');
  if (supportedFeatures !== undefined) device.supported_features = supportedFeatures;

  return device;
}

/** Narrow an untrusted widget payload into a validated CastControlSnapshot, or null if absent/invalid. */
export function parseCastControlSnapshot(raw: unknown): CastControlSnapshot | null {
  if (!isRecord(raw) || !Array.isArray(raw.devices)) return null;

  const devices: CastDevice[] = [];
  for (const item of raw.devices) {
    const parsed = parseCastDevice(item);
    if (parsed !== null) devices.push(parsed);
  }

  const snapshot: CastControlSnapshot = {
    title: readOptionalString(raw, 'title') ?? 'Cast Control',
    ws_connected: typeof raw.ws_connected === 'boolean' ? raw.ws_connected : false,
    last_updated: typeof raw.last_updated === 'string' ? raw.last_updated : '',
    devices,
  };

  const defaultEntity = readOptionalString(raw, 'default_entity');
  if (defaultEntity !== undefined) snapshot.default_entity = defaultEntity;

  return snapshot;
}

function devicePriority(state: string): number {
  return STATE_PRIORITY[state.toLowerCase()] ?? 7;
}

/** Return a new array ordered active-first while preserving original relative order on ties. */
export function sortDevicesActiveFirst(devices: readonly CastDevice[]): CastDevice[] {
  return [...devices].sort((a, b) => devicePriority(a.state) - devicePriority(b.state));
}

/**
 * Resolve which device should be focused:
 * 1. Pinned device, while still present in `devices`.
 * 2. First `playing` device.
 * 3. First `paused` device.
 * 4. `defaultEntity`, if present in `devices`.
 * 5. `devices[0]`.
 */
export function resolveActiveEntity(
  devices: readonly CastDevice[],
  pinnedEntityId: string | null,
  defaultEntity?: string,
): CastDevice | null {
  if (devices.length === 0) return null;

  if (pinnedEntityId !== null) {
    const pinned = devices.find((d) => d.entity_id === pinnedEntityId);
    if (pinned !== undefined) return pinned;
  }

  const playing = devices.find((d) => d.state === 'playing');
  if (playing !== undefined) return playing;

  const paused = devices.find((d) => d.state === 'paused');
  if (paused !== undefined) return paused;

  if (defaultEntity !== undefined) {
    const preferred = devices.find((d) => d.entity_id === defaultEntity);
    if (preferred !== undefined) return preferred;
  }

  return devices[0] ?? null;
}

/** Dispatch an allowlisted media_player service call to the widget action endpoint. */
export async function dispatchCastAction(
  widgetId: string,
  entityId: string,
  service: CastControlService,
  serviceData?: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = `/api/widgets/${encodeURIComponent(widgetId)}/action`;
  const body = {
    domain: 'media_player',
    service,
    entity_id: entityId,
    service_data: {
      ...(serviceData ?? {}),
      entity_id: entityId,
    },
  };

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    throw new Error(formatCastActionError(res.status, bodyText));
  }
}

/** Compute an optimistic next device state for an action without mutating the input. */
export function applyOptimisticCastAction(
  device: CastDevice,
  service: CastControlService,
  serviceData?: Record<string, unknown>,
): CastDevice {
  switch (service) {
    case 'media_play':
      return { ...device, state: 'playing' };
    case 'media_pause':
      return { ...device, state: 'paused' };
    case 'media_play_pause':
      return { ...device, state: device.state === 'playing' ? 'paused' : 'playing' };
    case 'media_stop':
      return { ...device, state: 'idle' };
    case 'turn_on':
      return {
        ...device,
        state: device.state === 'off' || device.state === 'standby' ? 'idle' : device.state,
      };
    case 'turn_off':
      return { ...device, state: 'off' };
    case 'volume_set': {
      const nextVol = serviceData ? readOptionalFiniteNumber(serviceData, 'volume_level') : undefined;
      return nextVol === undefined ? device : { ...device, volume_level: clampUnit(nextVol) };
    }
    case 'volume_mute': {
      const nextMute = serviceData ? readOptionalBoolean(serviceData, 'is_volume_muted') : undefined;
      return nextMute === undefined ? device : { ...device, is_volume_muted: nextMute };
    }
    case 'volume_up': {
      const base = device.volume_level ?? 0.5;
      return { ...device, volume_level: clampUnit(Number((base + VOLUME_STEP).toFixed(2))) };
    }
    case 'volume_down': {
      const base = device.volume_level ?? 0.5;
      return { ...device, volume_level: clampUnit(Number((base - VOLUME_STEP).toFixed(2))) };
    }
    case 'media_next_track':
    case 'media_previous_track':
      return device;
  }
}

/** Normalize a device state string into a CSS token for status dot styling. */
export function statusDotClass(state: string): string {
  switch (state.toLowerCase()) {
    case 'playing':
    case 'buffering':
      return 'playing';
    case 'paused':
      return 'paused';
    case 'idle':
    case 'on':
      return 'idle';
    case 'off':
    case 'standby':
      return 'off';
    default:
      return 'unavailable';
  }
}

/** Human-readable fallback label when no track/show title is reported. */
export function stateDisplayLabel(state: string): string {
  switch (state.toLowerCase()) {
    case 'playing':
      return 'Playing';
    case 'buffering':
      return 'Buffering';
    case 'paused':
      return 'Paused';
    case 'idle':
    case 'on':
      return 'Ready to cast';
    case 'off':
    case 'standby':
      return 'Off';
    case 'unavailable':
      return 'Unavailable';
    default:
      return 'Unknown';
  }
}
