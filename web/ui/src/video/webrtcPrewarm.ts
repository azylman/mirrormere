import { applyZeroLatencyPlayoutDelay, tryUnref } from './useWebRTCStream';

const DEFAULT_MAX_ENTRIES = 2;
const DEFAULT_TTL_MS = 20_000;
const DEFAULT_NEGOTIATION_TIMEOUT_MS = 5_000;
const ICE_GATHERING_TIMEOUT_MS = 500;

export interface PrewarmedConnection {
  url: string;
  pc: RTCPeerConnection;
  stream: MediaStream;
  createdAt: number;
}

export interface WebRTCPrewarmPoolOptions {
  maxEntries?: number | undefined;
  ttlMs?: number | undefined;
  negotiationTimeoutMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
  RTCPeerConnectionClass?: typeof RTCPeerConnection | undefined;
}

interface PoolEntry {
  url: string;
  pc: RTCPeerConnection;
  stream: MediaStream | null;
  createdAt: number;
  ttlTimer: ReturnType<typeof setTimeout> | null;
  negotiationTimer: ReturnType<typeof setTimeout> | null;
  iceTimer: ReturnType<typeof setTimeout> | null;
  iceCleanup: (() => void) | null;
  abortController: AbortController | null;
  disposed: boolean;
}

function detachHandlers(pc: RTCPeerConnection): void {
  pc.oniceconnectionstatechange = null;
  pc.onconnectionstatechange = null;
  pc.ontrack = null;
  pc.onicecandidate = null;
}

function closePeerConnection(pc: RTCPeerConnection): void {
  detachHandlers(pc);
  if (typeof pc.close === 'function') {
    try {
      pc.close();
    } catch {
      // Non-fatal if browser already tore down the peer connection.
    }
  }
}

function clearNegotiationTimer(entry: PoolEntry): void {
  if (entry.negotiationTimer) {
    clearTimeout(entry.negotiationTimer);
    entry.negotiationTimer = null;
  }
}

function clearEntryTimers(entry: PoolEntry): void {
  if (entry.ttlTimer) {
    clearTimeout(entry.ttlTimer);
    entry.ttlTimer = null;
  }
  if (entry.negotiationTimer) {
    clearTimeout(entry.negotiationTimer);
    entry.negotiationTimer = null;
  }
  if (entry.iceCleanup) {
    const cleanup = entry.iceCleanup;
    entry.iceCleanup = null;
    cleanup();
  }
}

function disposeEntry(entry: PoolEntry): void {
  entry.disposed = true;
  clearEntryTimers(entry);
  if (entry.abortController) {
    const controller = entry.abortController;
    entry.abortController = null;
    controller.abort();
  }
  closePeerConnection(entry.pc);
}

function isDeadPeerConnection(pc: RTCPeerConnection): boolean {
  const conn = pc.connectionState;
  const ice = pc.iceConnectionState;
  return conn === 'failed' || conn === 'closed' || ice === 'failed' || ice === 'closed';
}

function isStreamLive(stream: MediaStream | null): stream is MediaStream {
  if (!stream) return false;
  if ('active' in stream && typeof stream.active === 'boolean' && !stream.active) {
    return false;
  }
  if (typeof stream.getTracks === 'function') {
    const tracks = stream.getTracks();
    if (tracks.length > 0 && tracks.every((track) => track.readyState === 'ended')) {
      return false;
    }
  }
  return true;
}

function resolveIncomingStream(
  existing: MediaStream | null,
  event: RTCTrackEvent,
): MediaStream | null {
  if (event.streams[0]) {
    return event.streams[0];
  }
  const MediaStreamCtor =
    typeof MediaStream !== 'undefined'
      ? MediaStream
      : typeof window !== 'undefined'
        ? window.MediaStream
        : null;
  const stream = existing ?? (MediaStreamCtor ? new MediaStreamCtor() : null);
  if (stream && typeof stream.addTrack === 'function') {
    stream.addTrack(event.track);
  }
  return stream;
}

function parseAnswerSDP(text: string): string {
  try {
    const parsed = JSON.parse(text) as { sdp?: string } | null;
    if (parsed && typeof parsed.sdp === 'string') {
      return parsed.sdp;
    }
  } catch {
    // Response is raw SDP text.
  }
  return text;
}

function waitForIceGathering(entry: PoolEntry): Promise<void> {
  const { pc } = entry;
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;

    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (entry.iceTimer) {
        clearTimeout(entry.iceTimer);
        entry.iceTimer = null;
      }
      if (typeof pc.removeEventListener === 'function') {
        pc.removeEventListener('icegatheringstatechange', onStateChange);
      }
      entry.iceCleanup = null;
      resolve();
    };

    const onStateChange = (): void => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };

    entry.iceCleanup = finish;
    if (typeof pc.addEventListener === 'function') {
      pc.addEventListener('icegatheringstatechange', onStateChange);
    }

    entry.iceTimer = setTimeout(finish, ICE_GATHERING_TIMEOUT_MS);
    tryUnref(entry.iceTimer);
  });
}

function applyZeroLatencyToReceivers(pc: RTCPeerConnection): void {
  if (typeof pc.getReceivers !== 'function') return;
  for (const receiver of pc.getReceivers()) {
    applyZeroLatencyPlayoutDelay(receiver);
  }
}

/**
 * Bounded, visibility-aware client-side WebRTC WHEP pre-warming pool.
 * Keeps at most `maxEntries` peer connections warm for `ttlMs`, closing
 * evicted, expired, failed, and un-claimed connections automatically.
 */
export class WebRTCPrewarmPool {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly negotiationTimeoutMs: number;
  private readonly fetchFn: typeof fetch | undefined;
  private readonly pcClass: typeof RTCPeerConnection | undefined;
  private readonly entries = new Map<string, PoolEntry>();

  constructor(options: WebRTCPrewarmPoolOptions = {}) {
    this.maxEntries = Math.max(0, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.negotiationTimeoutMs = options.negotiationTimeoutMs ?? DEFAULT_NEGOTIATION_TIMEOUT_MS;
    this.fetchFn = options.fetchFn;
    this.pcClass = options.RTCPeerConnectionClass;
  }

  prewarm(url: string): void {
    if (!url.trim() || this.maxEntries <= 0) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    const existing = this.entries.get(url);
    if (existing) {
      if (this.isExpiredOrDead(existing)) {
        this.evict(url);
      } else {
        return;
      }
    }

    const PeerConnection =
      this.pcClass ??
      (typeof RTCPeerConnection !== 'undefined' ? RTCPeerConnection : null);
    if (!PeerConnection) return;

    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.evict(oldestKey);
    }

    let pc: RTCPeerConnection;
    try {
      pc = new PeerConnection();
    } catch (err: unknown) {
      console.warn('[MirrormereVideo] WebRTC prewarm RTCPeerConnection init error:', err);
      return;
    }

    const entry: PoolEntry = {
      url,
      pc,
      stream: null,
      createdAt: Date.now(),
      ttlTimer: null,
      negotiationTimer: null,
      iceTimer: null,
      iceCleanup: null,
      abortController: null,
      disposed: false,
    };
    this.entries.set(url, entry);

    entry.ttlTimer = setTimeout(() => {
      entry.ttlTimer = null;
      if (this.entries.get(url) === entry) {
        this.evict(url);
      }
    }, this.ttlMs);
    tryUnref(entry.ttlTimer);

    if (typeof pc.addTransceiver === 'function') {
      const videoTransceiver = pc.addTransceiver('video', { direction: 'recvonly' });
      applyZeroLatencyPlayoutDelay(videoTransceiver.receiver);
      try {
        pc.addTransceiver('audio', { direction: 'recvonly' });
      } catch {
        // Non-fatal if browser does not support audio recvonly transceiver.
      }
    }

    pc.ontrack = (event: RTCTrackEvent) => {
      if (entry.disposed || this.entries.get(url) !== entry) return;
      if (event.track.kind === 'video') {
        applyZeroLatencyPlayoutDelay(event.receiver);
      }
      const stream = resolveIncomingStream(entry.stream, event);
      if (stream) {
        entry.stream = stream;
      }
    };

    const handleStateChange = (): void => {
      if (entry.disposed || this.entries.get(url) !== entry) return;
      if (isDeadPeerConnection(pc)) {
        this.evict(url);
      }
    };
    pc.onconnectionstatechange = handleStateChange;
    pc.oniceconnectionstatechange = handleStateChange;

    void this.negotiate(entry);
  }

  claim(url: string): PrewarmedConnection | null {
    const entry = this.entries.get(url);
    if (!entry) return null;

    if (this.isExpiredOrDead(entry)) {
      this.evict(url);
      return null;
    }

    if (!entry.stream) {
      return null;
    }

    if (!isStreamLive(entry.stream)) {
      this.evict(url);
      return null;
    }

    entry.disposed = true;
    clearEntryTimers(entry);
    entry.abortController = null;
    detachHandlers(entry.pc);
    this.entries.delete(url);

    return {
      url: entry.url,
      pc: entry.pc,
      stream: entry.stream,
      createdAt: entry.createdAt,
    };
  }

  evict(url: string): void {
    const entry = this.entries.get(url);
    if (!entry) return;
    this.entries.delete(url);
    disposeEntry(entry);
  }

  clear(): void {
    const snapshot = [...this.entries.values()];
    this.entries.clear();
    for (const entry of snapshot) {
      disposeEntry(entry);
    }
  }

  has(url: string): boolean {
    const entry = this.entries.get(url);
    if (!entry) return false;
    if (this.isExpiredOrDead(entry)) {
      this.evict(url);
      return false;
    }
    return true;
  }

  size(): number {
    return this.entries.size;
  }

  private isExpiredOrDead(entry: PoolEntry): boolean {
    return Date.now() - entry.createdAt >= this.ttlMs || isDeadPeerConnection(entry.pc);
  }

  private getEffectiveFetch(): typeof fetch {
    if (this.fetchFn) return this.fetchFn;
    if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
      return window.fetch.bind(window);
    }
    return fetch;
  }

  private async negotiate(entry: PoolEntry): Promise<void> {
    const { pc, url } = entry;
    const isStale = (): boolean => entry.disposed || this.entries.get(url) !== entry;

    try {
      const offer = await pc.createOffer();
      if (isStale()) return;

      await pc.setLocalDescription(offer);
      if (isStale()) return;

      await waitForIceGathering(entry);
      if (isStale()) return;

      const sdpPayload = pc.localDescription ? pc.localDescription.sdp : offer.sdp;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      entry.abortController = controller;

      entry.negotiationTimer = setTimeout(() => {
        entry.negotiationTimer = null;
        controller?.abort();
        if (!isStale()) {
          this.evict(url);
        }
      }, this.negotiationTimeoutMs);
      tryUnref(entry.negotiationTimer);

      const res = await this.getEffectiveFetch()(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: sdpPayload ?? null,
        signal: controller ? controller.signal : null,
      });
      if (isStale()) return;

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const text = await res.text();
      if (isStale()) return;

      clearNegotiationTimer(entry);
      entry.abortController = null;

      await pc.setRemoteDescription({ type: 'answer', sdp: parseAnswerSDP(text) });
      if (isStale()) return;

      applyZeroLatencyToReceivers(pc);
    } catch (err: unknown) {
      if (!isStale()) {
        console.warn('[MirrormereVideo] WebRTC prewarm negotiation failed:', err);
        this.evict(url);
      }
    }
  }
}

export const defaultPrewarmPool = new WebRTCPrewarmPool();

export function resetDefaultPrewarmPool(): void {
  defaultPrewarmPool.clear();
}
