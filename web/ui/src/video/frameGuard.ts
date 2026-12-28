import { useEffect, useRef, useState, type RefObject } from 'react';

const SAMPLE_SIZE = 16;
const BLACK_MAX_CHANNEL = 8;
const GREEN_MIN_VALUE = 90;
const GREEN_DOMINANCE_RATIO = 1.4;
const FLAT_TOLERANCE = 4;
const DEFAULT_TIMEOUT_MS = 2500;
const DEFAULT_POLL_INTERVAL_MS = 80;

type FrameInspectionStatus = 'ready' | 'corrupt' | 'unavailable';

let sharedCanvas: HTMLCanvasElement | null = null;

function getSharedCanvas(): HTMLCanvasElement | null {
  if (sharedCanvas) return sharedCanvas;
  if (typeof document === 'undefined') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  sharedCanvas = canvas;
  return sharedCanvas;
}

/**
 * Analyzes RGBA pixel bytes and returns true when the frame looks uninitialized/black,
 * YUV-zero green, or a uniform flat solid color.
 */
export function isCorruptVideoFrame(rgba: Uint8ClampedArray): boolean {
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount === 0) {
    return false;
  }

  const r0 = rgba[0] ?? 0;
  const g0 = rgba[1] ?? 0;
  const b0 = rgba[2] ?? 0;

  let blackCount = 0;
  let greenCount = 0;
  let allFlat = true;

  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    const r = rgba[offset] ?? 0;
    const g = rgba[offset + 1] ?? 0;
    const b = rgba[offset + 2] ?? 0;

    if (Math.max(r, g, b) <= BLACK_MAX_CHANNEL) {
      blackCount++;
    }
    if (
      g >= GREEN_MIN_VALUE &&
      g > r * GREEN_DOMINANCE_RATIO &&
      g > b * GREEN_DOMINANCE_RATIO
    ) {
      greenCount++;
    }
    if (
      allFlat &&
      (Math.abs(r - r0) > FLAT_TOLERANCE ||
        Math.abs(g - g0) > FLAT_TOLERANCE ||
        Math.abs(b - b0) > FLAT_TOLERANCE)
    ) {
      allFlat = false;
    }
  }

  if (allFlat) {
    return true;
  }
  if (blackCount * 100 >= pixelCount * 95) {
    return true;
  }
  if (greenCount * 4 >= pixelCount * 3) {
    return true;
  }

  return false;
}

function hasReadyVideoFrame(video: HTMLVideoElement | null): video is HTMLVideoElement {
  return Boolean(video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0);
}

/**
 * Samples the current video frame onto a reusable 16x16 offscreen canvas to check
 * whether it is ready to display or still showing a corrupt initial keyframe.
 * Returns 'unavailable' when video metadata/data is not ready, 2D canvas is unsupported,
 * or canvas readback throws (for example, cross-origin SecurityError).
 */
export function inspectVideoFrame(
  video: HTMLVideoElement,
  options?: { canvas?: HTMLCanvasElement | null | undefined },
): FrameInspectionStatus {
  if (!hasReadyVideoFrame(video)) {
    return 'unavailable';
  }

  try {
    const canvas = options?.canvas !== undefined ? options.canvas : getSharedCanvas();
    if (!canvas || typeof canvas.getContext !== 'function') {
      return 'unavailable';
    }

    if (canvas.width !== SAMPLE_SIZE) {
      canvas.width = SAMPLE_SIZE;
    }
    if (canvas.height !== SAMPLE_SIZE) {
      canvas.height = SAMPLE_SIZE;
    }

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return 'unavailable';
    }

    ctx.drawImage(video, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const imageData = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return isCorruptVideoFrame(imageData.data) ? 'corrupt' : 'ready';
  } catch {
    return 'unavailable';
  }
}

/**
 * Waits until the video element presents a verified non-corrupt frame for the active
 * stream key. Uses requestVideoFrameCallback when available and falls back to bounded
 * polling, plus a safety timeout and graceful unavailable/CORS fallback.
 */
export function useVerifiedVideoReady(
  videoRef: RefObject<HTMLVideoElement | null>,
  options: {
    enabled: boolean;
    streamKey: string | null;
    timeoutMs?: number | undefined;
    pollIntervalMs?: number | undefined;
  },
): boolean {
  const {
    enabled,
    streamKey,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  } = options;

  const [prevEnabled, setPrevEnabled] = useState(enabled);
  const [prevStreamKey, setPrevStreamKey] = useState(streamKey);
  const [isFrameReady, setIsFrameReady] = useState(false);
  const verifiedStreamKeyRef = useRef<string | null>(null);

  if (enabled !== prevEnabled || streamKey !== prevStreamKey) {
    setPrevEnabled(enabled);
    setPrevStreamKey(streamKey);
    setIsFrameReady(false);
  }

  useEffect(() => {
    if (!enabled || streamKey === null) {
      verifiedStreamKeyRef.current = null;
      return;
    }
    if (verifiedStreamKeyRef.current === streamKey) {
      return;
    }
    verifiedStreamKeyRef.current = null;

    let cancelled = false;
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let pollTimerId: ReturnType<typeof setTimeout> | null = null;
    let rvfcHandle: number | null = null;
    let rvfcVideo: HTMLVideoElement | null = null;

    const cleanup = (): void => {
      cancelled = true;
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (pollTimerId !== null) {
        clearTimeout(pollTimerId);
        pollTimerId = null;
      }
      if (
        rvfcHandle !== null &&
        rvfcVideo &&
        typeof rvfcVideo.cancelVideoFrameCallback === 'function'
      ) {
        try {
          rvfcVideo.cancelVideoFrameCallback(rvfcHandle);
        } catch {
          // ignore
        }
      }
      rvfcHandle = null;
      rvfcVideo = null;
    };

    const markReady = (): void => {
      if (cancelled || settled) {
        return;
      }
      settled = true;
      verifiedStreamKeyRef.current = streamKey;
      cleanup();
      setIsFrameReady(true);
    };

    const scheduleNext = (video: HTMLVideoElement | null): void => {
      if (cancelled || settled) {
        return;
      }
      if (video && typeof video.requestVideoFrameCallback === 'function') {
        rvfcVideo = video;
        rvfcHandle = video.requestVideoFrameCallback(() => {
          rvfcHandle = null;
          rvfcVideo = null;
          check();
        });
        return;
      }
      pollTimerId = setTimeout(() => {
        pollTimerId = null;
        check();
      }, pollIntervalMs);
    };

    const check = (): void => {
      if (cancelled || settled) {
        return;
      }
      const video = videoRef.current;
      if (hasReadyVideoFrame(video)) {
        const status = inspectVideoFrame(video);
        if (status === 'ready' || status === 'unavailable') {
          markReady();
          return;
        }
      }
      scheduleNext(video);
    };

    timeoutId = setTimeout(() => {
      timeoutId = null;
      markReady();
    }, timeoutMs);

    check();

    return cleanup;
  }, [enabled, streamKey, videoRef, timeoutMs, pollIntervalMs]);

  return isFrameReady;
}
