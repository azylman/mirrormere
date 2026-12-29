import { useEffect, useRef } from 'react';
import type { VideoSource } from '../sse/types';
import { defaultPrewarmPool, type WebRTCPrewarmPool } from './webrtcPrewarm';

export function tryUnref(timer: unknown): void {
  if (!timer) return;
  const unrefable = timer as { unref?: () => void };
  if (typeof unrefable.unref === 'function') {
    unrefable.unref();
  }
}

export function applyZeroLatencyPlayoutDelay(receiver?: RTCRtpReceiver | null): void {
  if (!receiver) return;
  try {
    if ('playoutDelayHint' in receiver) {
      (receiver as { playoutDelayHint?: number }).playoutDelayHint = 0;
    }
  } catch {
    // Non-fatal if browser blocks or throws on playoutDelayHint
  }
}

const autoplayMutedElements = new WeakSet<HTMLMediaElement>();

export function isAutoplayMuted(element: HTMLMediaElement): boolean {
  return autoplayMutedElements.has(element);
}

export function safePlay(video: HTMLVideoElement | null): void {
  if (!video || typeof video.play !== 'function') return;
  try {
    const p = video.play();
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- jsdom's play() returns undefined, not a Promise
    if (p !== undefined && typeof p.catch === 'function') {
      p.catch((err: unknown) => {
        const isNotAllowed = (err as { name?: unknown } | null)?.name === 'NotAllowedError';
        if (isNotAllowed && !video.muted) {
          video.muted = true;
          autoplayMutedElements.add(video);
          try {
            const retry = video.play();
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- jsdom's play() returns undefined, not a Promise
            if (retry !== undefined && typeof retry.catch === 'function') {
              retry.catch((retryErr: unknown) => {
                console.warn('[MirrormereVideo] Playback prevented by browser autoplay policy:', retryErr);
              });
            }
          } catch {
            // ignore
          }
          return;
        }
        console.warn('[MirrormereVideo] Playback prevented by browser autoplay policy:', err);
      });
    }
  } catch {
    // ignore
  }
}

export interface UseWebRTCStreamOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  stream: VideoSource | null;
  enabled?: boolean;
  fetchFn?: typeof fetch | undefined;
  RTCPeerConnectionClass?: typeof RTCPeerConnection | undefined;
  prewarmPool?: WebRTCPrewarmPool | undefined;
  negotiationTimeout?: number;
  disconnectTimeout?: number;
  maxReconnectAttempts?: number;
  reconnectBaseDelay?: number;
  reconnectBackoffFactor?: number;
  onFallback?: () => void;
  onConnected?: () => void;
}

/**
 * Custom hook managing WebRTC WHEP negotiation, zero-latency playout delay,
 * ICE watchdog, auto-reconnect backoff, and hardware decode buffer flushing.
 */
export function useWebRTCStream({
  videoRef,
  stream,
  enabled = true,
  fetchFn,
  RTCPeerConnectionClass,
  prewarmPool = defaultPrewarmPool,
  negotiationTimeout = 5000,
  disconnectTimeout = 2000,
  maxReconnectAttempts = 3,
  reconnectBaseDelay = 1000,
  reconnectBackoffFactor = 1.5,
  onFallback,
  onConnected,
}: UseWebRTCStreamOptions): void {
  const streamId = stream?.id;
  const streamUrl = stream?.stream_url;
  const streamType = stream?.type;

  const onFallbackRef = useRef(onFallback);
  const onConnectedRef = useRef(onConnected);
  const fetchRef = useRef(fetchFn);
  const pcClassRef = useRef(RTCPeerConnectionClass);
  const prewarmPoolRef = useRef(prewarmPool);

  useEffect(() => {
    onFallbackRef.current = onFallback;
    onConnectedRef.current = onConnected;
    fetchRef.current = fetchFn;
    pcClassRef.current = RTCPeerConnectionClass;
    prewarmPoolRef.current = prewarmPool;
  }, [onFallback, onConnected, fetchFn, RTCPeerConnectionClass, prewarmPool]);

  useEffect(() => {
    if (!enabled || !streamUrl) {
      return;
    }

    let cancelled = false;
    // Read through a call: cleanup flips `isCancelled()` across awaits, which TS narrowing cannot see.
    const isCancelled = (): boolean => cancelled;
    let pc: RTCPeerConnection | null = null;
    let mountedVideoEl: HTMLVideoElement | null = videoRef.current;
    let reconnectAttempts = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const PeerConnection =
      pcClassRef.current ||
      (typeof RTCPeerConnection !== 'undefined' ? RTCPeerConnection : null);

    const closePC = (targetPC: RTCPeerConnection | null): void => {
      if (!targetPC) return;
      targetPC.oniceconnectionstatechange = null;
      targetPC.onconnectionstatechange = null;
      targetPC.ontrack = null;
      targetPC.onicecandidate = null;
      if (typeof targetPC.close === 'function') {
        try {
          targetPC.close();
        } catch {
          // ignore
        }
      }
    };

    const flushHardwareBuffer = (): void => {
      const videoEl = videoRef.current ?? mountedVideoEl;
      if (videoEl) {
        videoEl.srcObject = null;
        if (typeof videoEl.load === 'function') {
          try {
            videoEl.load();
          } catch {
            // ignore
          }
        }
      }
    };

    const scheduleReconnect = (): void => {
      if (isCancelled() || reconnectTimer) return;

      if (reconnectAttempts >= maxReconnectAttempts) {
        console.warn(
          `[MirrormereVideo] WebRTC stream ${streamId ?? 'unknown'} reconnect attempts exhausted (${maxReconnectAttempts}). Falling back.`,
        );
        onFallbackRef.current?.();
        return;
      }

      reconnectAttempts++;
      const delay = Math.round(
        reconnectBaseDelay * Math.pow(reconnectBackoffFactor, reconnectAttempts - 1),
      );

      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (isCancelled()) return;
        void reconnect();
      }, delay);
      tryUnref(reconnectTimer);
    };

    const handleConnectionChange = (currentPC: RTCPeerConnection): void => {
      if (isCancelled()) return;

      const connState = currentPC.connectionState;
      const iceState = currentPC.iceConnectionState;

      // 1. Healthy connected
      if (connState === 'connected' || iceState === 'connected' || iceState === 'completed') {
        if (disconnectTimer) {
          clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        reconnectAttempts = 0;
        onConnectedRef.current?.();
        return;
      }

      // 2. In progress
      if (connState === 'connecting' || iceState === 'checking') {
        if (disconnectTimer) {
          clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        return;
      }

      // 3. Failed
      if (connState === 'failed' || iceState === 'failed') {
        if (disconnectTimer) {
          clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        scheduleReconnect();
        return;
      }

      // 4. Disconnected with 2000ms grace period
      if (connState === 'disconnected' || iceState === 'disconnected') {
        if (!disconnectTimer) {
          disconnectTimer = setTimeout(() => {
            disconnectTimer = null;
            if (isCancelled()) return;
            scheduleReconnect();
          }, disconnectTimeout);
          tryUnref(disconnectTimer);
        }
        return;
      }
      // 'closed' needs no branch: it is only reached through our own close(), which fires no state-change event.
    };

    const negotiate = async (currentPC: RTCPeerConnection): Promise<void> => {
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      try {
        const offer = await currentPC.createOffer();
        if (isCancelled() || pc !== currentPC) {
          closePC(currentPC);
          return;
        }

        await currentPC.setLocalDescription(offer);
        if (isCancelled() || pc !== currentPC) {
          closePC(currentPC);
          return;
        }

        // Wait for ICE gathering completion or 500ms safety timeout
        await new Promise<void>((resolve) => {
          if (currentPC.iceGatheringState === 'complete') { resolve(); return; }
          let settled = false;
          let iceTimer: ReturnType<typeof setTimeout> | null = null;

          const cleanup = (): void => {
            if (iceTimer) {
              clearTimeout(iceTimer);
              iceTimer = null;
            }
            if (typeof currentPC.removeEventListener === 'function') {
              currentPC.removeEventListener('icegatheringstatechange', check);
            }
          };

          const check = (): void => {
            if (currentPC.iceGatheringState === 'complete' && !settled) {
              settled = true;
              cleanup();
              resolve();
            }
          };

          if (typeof currentPC.addEventListener === 'function') {
            currentPC.addEventListener('icegatheringstatechange', check);
          }

          iceTimer = setTimeout(() => {
            if (!settled) {
              settled = true;
              cleanup();
              resolve();
            }
          }, 500);
          tryUnref(iceTimer);
        });

        if (isCancelled() || pc !== currentPC) {
          closePC(currentPC);
          return;
        }

        const sdpPayload = currentPC.localDescription ? currentPC.localDescription.sdp : offer.sdp;
        const effectiveFetch =
          fetchRef.current ||
          (typeof window !== 'undefined' && typeof window.fetch === 'function'
            ? window.fetch.bind(window)
            : fetch);

        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        if (controller) {
          timeoutId = setTimeout(() => { controller.abort(); }, negotiationTimeout);
          tryUnref(timeoutId);
        }

        const res = await effectiveFetch(streamUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/sdp' },
          body: sdpPayload ?? null,
          signal: controller ? controller.signal : null,
        });

        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }

        if (isCancelled() || pc !== currentPC) {
          closePC(currentPC);
          return;
        }

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const text = await res.text();
        if (isCancelled() || pc !== currentPC) {
          closePC(currentPC);
          return;
        }

        let answerSDP = text;
        try {
          const json = JSON.parse(text) as { sdp?: string } | null;
          if (json && typeof json.sdp === 'string') {
            answerSDP = json.sdp;
          }
        } catch {
          // Payload is raw SDP text
        }

        await currentPC.setRemoteDescription({ type: 'answer', sdp: answerSDP });
        if (typeof currentPC.getReceivers === 'function') {
          for (const receiver of currentPC.getReceivers()) {
            if (receiver.track.kind === 'video') {
              applyZeroLatencyPlayoutDelay(receiver);
            }
          }
        }
      } catch (err: unknown) {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
        if (!isCancelled()) {
          console.warn('[MirrormereVideo] WebRTC SDP negotiation failed:', err);
          closePC(currentPC);
          if (pc === currentPC) pc = null;
          scheduleReconnect();
        }
      }
    };

    const connect = async (): Promise<void> => {
      if (isCancelled()) return;

      const claimed = prewarmPoolRef.current.claim(streamUrl);
      if (claimed) {
        const claimedPC = claimed.pc;
        pc = claimedPC;
        if (typeof claimedPC.getReceivers === 'function') {
          for (const receiver of claimedPC.getReceivers()) {
            if (receiver.track.kind === 'video') {
              applyZeroLatencyPlayoutDelay(receiver);
            }
          }
        }
        const videoEl = videoRef.current;
        if (videoEl) {
          mountedVideoEl = videoEl;
          videoEl.srcObject = claimed.stream;
        }
        const onConnChange = (): void => { handleConnectionChange(claimedPC); };
        claimedPC.oniceconnectionstatechange = onConnChange;
        claimedPC.onconnectionstatechange = onConnChange;
        safePlay(videoRef.current);
        onConnectedRef.current?.();
        return;
      }

      if (!PeerConnection) return;

      try {
        const newPC = new PeerConnection();
        pc = newPC;

        if (typeof newPC.addTransceiver === 'function') {
          const videoTransceiver = newPC.addTransceiver('video', { direction: 'recvonly' });
          newPC.addTransceiver('audio', { direction: 'recvonly' });
          applyZeroLatencyPlayoutDelay(videoTransceiver.receiver);
        }

        newPC.ontrack = (event: RTCTrackEvent) => {
          if (isCancelled()) return;
          if (event.track.kind === 'video') {
            applyZeroLatencyPlayoutDelay(event.receiver);
          }
          const videoEl = videoRef.current;
          if (!videoEl) return;
          mountedVideoEl = videoEl;

          if (event.streams[0]) {
            videoEl.srcObject = event.streams[0];
          } else {
            const MediaStreamConstructor =
              typeof MediaStream !== 'undefined'
                ? MediaStream
                : typeof window !== 'undefined'
                  ? window.MediaStream
                  : null;
            if (!videoEl.srcObject && MediaStreamConstructor) {
              videoEl.srcObject = new MediaStreamConstructor();
            }
            if (
              videoEl.srcObject &&
              typeof (videoEl.srcObject as MediaStream).addTrack === 'function'
            ) {
              (videoEl.srcObject as MediaStream).addTrack(event.track);
            }
          }
        };

        const onConnChange = (): void => { handleConnectionChange(newPC); };
        newPC.oniceconnectionstatechange = onConnChange;
        newPC.onconnectionstatechange = onConnChange;

        await negotiate(newPC);
      } catch (err: unknown) {
        console.warn('[MirrormereVideo] RTCPeerConnection initialization error:', err);
        if (!isCancelled()) {
          scheduleReconnect();
        }
      }

      safePlay(videoRef.current);
    };

    const reconnect = async (): Promise<void> => {
      if (isCancelled()) return;
      closePC(pc);
      pc = null;
      flushHardwareBuffer();
      await connect();
    };

    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      if (disconnectTimer) {
        clearTimeout(disconnectTimer);
      }
      closePC(pc);
      pc = null;
      flushHardwareBuffer();
    };
  }, [
    enabled,
    streamId,
    streamUrl,
    streamType,
    videoRef,
    negotiationTimeout,
    disconnectTimeout,
    maxReconnectAttempts,
    reconnectBaseDelay,
    reconnectBackoffFactor,
  ]);
}
