import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  inspectVideoFrame,
  isCorruptVideoFrame,
  useVerifiedVideoReady,
} from './frameGuard';

const SAMPLE_PIXELS = 16 * 16;

function makeSolidRgba(r: number, g: number, b: number, count = SAMPLE_PIXELS): Uint8ClampedArray {
  const data = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  }
  return data;
}

function makeVariedRgba(count = SAMPLE_PIXELS): Uint8ClampedArray {
  const data = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    data[i * 4] = (i * 17) % 256;
    data[i * 4 + 1] = (i * 31 + 40) % 256;
    data[i * 4 + 2] = (i * 53 + 90) % 256;
    data[i * 4 + 3] = 255;
  }
  return data;
}

function makeMixedRgba(
  primary: [number, number, number],
  primaryCount: number,
  total = SAMPLE_PIXELS,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(total * 4);
  for (let i = 0; i < total; i++) {
    if (i < primaryCount) {
      data[i * 4] = primary[0];
      data[i * 4 + 1] = primary[1];
      data[i * 4 + 2] = primary[2];
    } else {
      // Non-black, non-green varied filler so boundary counts remain exact
      data[i * 4] = i % 2 === 0 ? 220 : 140;
      data[i * 4 + 1] = 40;
      data[i * 4 + 2] = i % 2 === 0 ? 60 : 210;
    }
    data[i * 4 + 3] = 255;
  }
  return data;
}

function createMockVideo(overrides: Partial<{
  readyState: number;
  videoWidth: number;
  videoHeight: number;
}> = {}): HTMLVideoElement {
  const video = document.createElement('video');
  Object.defineProperty(video, 'readyState', {
    configurable: true,
    value: overrides.readyState ?? 2,
  });
  Object.defineProperty(video, 'videoWidth', {
    configurable: true,
    value: overrides.videoWidth ?? 640,
  });
  Object.defineProperty(video, 'videoHeight', {
    configurable: true,
    value: overrides.videoHeight ?? 480,
  });
  return video;
}

function createMockCanvas(
  rgba: Uint8ClampedArray,
  overrides: {
    getContext?: () => CanvasRenderingContext2D | null;
    drawImage?: () => void;
    getImageData?: () => ImageData;
  } = {},
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const ctx = {
    drawImage: overrides.drawImage ?? vi.fn(),
    getImageData:
      overrides.getImageData ??
      vi.fn(() => ({ data: rgba, width: 16, height: 16, colorSpace: 'srgb' }) as ImageData),
  } as unknown as CanvasRenderingContext2D;

  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value: overrides.getContext ?? vi.fn(() => ctx),
  });
  return canvas;
}

function stubCanvasContext(
  getImageData: () => ImageData,
): void {
  const ctx = {
    drawImage: vi.fn(),
    getImageData: vi.fn(getImageData),
  } as unknown as CanvasRenderingContext2D;

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx);
}

describe('isCorruptVideoFrame', () => {
  it('returns false for empty or sub-pixel arrays', () => {
    expect(isCorruptVideoFrame(new Uint8ClampedArray(0))).toBe(false);
    expect(isCorruptVideoFrame(new Uint8ClampedArray(3))).toBe(false);
  });

  it('rejects uninitialized black frames at or above 95%', () => {
    expect(isCorruptVideoFrame(makeSolidRgba(0, 0, 0))).toBe(true);
    expect(isCorruptVideoFrame(makeMixedRgba([8, 4, 2], 95, 100))).toBe(true);
    expect(isCorruptVideoFrame(makeMixedRgba([8, 4, 2], 94, 100))).toBe(false);
  });

  it('rejects YUV-zero green frames at or above 75%', () => {
    expect(isCorruptVideoFrame(makeSolidRgba(0, 135, 0))).toBe(true);
    expect(isCorruptVideoFrame(makeMixedRgba([10, 120, 10], 75, 100))).toBe(true);
    expect(isCorruptVideoFrame(makeMixedRgba([10, 120, 10], 74, 100))).toBe(false);
    // Green below minimum brightness threshold should not trigger green rule alone
    expect(isCorruptVideoFrame(makeMixedRgba([10, 89, 10], 80, 100))).toBe(false);
  });

  it('rejects uniform flat solid-color frames within +/- 4 across RGB', () => {
    const nearlyFlat = makeSolidRgba(120, 120, 120, 16);
    nearlyFlat[4] = 124;
    nearlyFlat[5] = 116;
    nearlyFlat[6] = 122;
    nearlyFlat[7] = 10; // alpha variation does not make RGB varied
    expect(isCorruptVideoFrame(nearlyFlat)).toBe(true);

    nearlyFlat[4] = 125;
    expect(isCorruptVideoFrame(nearlyFlat)).toBe(false);
  });

  it('accepts normal varied frames', () => {
    expect(isCorruptVideoFrame(makeVariedRgba())).toBe(false);
  });
});

describe('inspectVideoFrame', () => {
  it('returns unavailable when video is not ready or has zero dimensions', () => {
    const canvas = createMockCanvas(makeVariedRgba());
    expect(inspectVideoFrame(createMockVideo({ readyState: 1 }), { canvas })).toBe('unavailable');
    expect(inspectVideoFrame(createMockVideo({ videoWidth: 0 }), { canvas })).toBe('unavailable');
    expect(inspectVideoFrame(createMockVideo({ videoHeight: 0 }), { canvas })).toBe('unavailable');
  });

  it('returns unavailable when canvas or 2D context is unavailable', () => {
    const video = createMockVideo();
    expect(inspectVideoFrame(video, { canvas: null })).toBe('unavailable');

    const canvasWithoutCtx = createMockCanvas(makeVariedRgba(), {
      getContext: () => null,
    });
    expect(inspectVideoFrame(video, { canvas: canvasWithoutCtx })).toBe('unavailable');
  });

  it('returns unavailable on cross-origin SecurityError without throwing', () => {
    const video = createMockVideo();
    const taintedCanvas = createMockCanvas(makeVariedRgba(), {
      getImageData: () => {
        throw new DOMException('Tainted canvas', 'SecurityError');
      },
    });
    expect(inspectVideoFrame(video, { canvas: taintedCanvas })).toBe('unavailable');
  });

  it('returns corrupt for green or black frames and ready for varied frames', () => {
    const video = createMockVideo();
    expect(inspectVideoFrame(video, { canvas: createMockCanvas(makeSolidRgba(0, 140, 0)) })).toBe(
      'corrupt',
    );
    expect(inspectVideoFrame(video, { canvas: createMockCanvas(makeSolidRgba(0, 0, 0)) })).toBe(
      'corrupt',
    );
    expect(inspectVideoFrame(video, { canvas: createMockCanvas(makeVariedRgba()) })).toBe('ready');
  });

  it('resizes a provided canvas to 16x16 and passes willReadFrequently', () => {
    const video = createMockVideo();
    const getContext = vi.fn(() => ({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: makeVariedRgba(), width: 16, height: 16 })),
    })) as unknown as () => CanvasRenderingContext2D | null;
    const canvas = createMockCanvas(makeVariedRgba(), { getContext });
    canvas.width = 300;
    canvas.height = 150;

    expect(inspectVideoFrame(video, { canvas })).toBe('ready');
    expect(canvas.width).toBe(16);
    expect(canvas.height).toBe(16);
    expect(getContext).toHaveBeenCalledWith('2d', { willReadFrequently: true });
  });
});

describe('useVerifiedVideoReady', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays false when disabled or streamKey is null', () => {
    vi.useFakeTimers();
    const videoRef = { current: createMockVideo() };

    const { result, rerender } = renderHook<boolean, { enabled: boolean; streamKey: string | null }>(
      ({ enabled, streamKey }) => useVerifiedVideoReady(videoRef, { enabled, streamKey }),
      { initialProps: { enabled: false, streamKey: 'cam-1' } },
    );

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);

    rerender({ enabled: true, streamKey: null });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(false);
  });

  it('marks ready immediately on cross-origin SecurityError when readyState >= 2', () => {
    stubCanvasContext(() => {
      throw new DOMException('Tainted canvas', 'SecurityError');
    });

    const videoRef = { current: createMockVideo({ readyState: 2 }) };
    const { result } = renderHook(() =>
      useVerifiedVideoReady(videoRef, { enabled: true, streamKey: 'cors-cam' }),
    );
    expect(result.current).toBe(true);
  });

  it('resets readiness when enabled toggles false and back to true with the same streamKey', () => {
    vi.useFakeTimers();

    let currentRgba = makeVariedRgba();
    stubCanvasContext(() => ({ data: currentRgba, width: 16, height: 16, colorSpace: 'srgb' }) as ImageData);

    const videoRef = { current: createMockVideo({ readyState: 2 }) };
    const { result, rerender } = renderHook(
      ({ enabled, streamKey }: { enabled: boolean; streamKey: string | null }) =>
        useVerifiedVideoReady(videoRef, { enabled, streamKey, pollIntervalMs: 80 }),
      { initialProps: { enabled: true, streamKey: 'same-cam' } },
    );

    expect(result.current).toBe(true);

    rerender({ enabled: false, streamKey: 'same-cam' });
    expect(result.current).toBe(false);

    currentRgba = makeSolidRgba(0, 140, 0);
    rerender({ enabled: true, streamKey: 'same-cam' });
    expect(result.current).toBe(false);

    currentRgba = makeVariedRgba();
    act(() => {
      vi.advanceTimersByTime(80);
    });
    expect(result.current).toBe(true);
  });

  it('waits past corrupt frames via requestVideoFrameCallback and resets on streamKey change', () => {
    vi.useFakeTimers();

    let currentRgba = makeSolidRgba(0, 150, 0);
    stubCanvasContext(() => ({ data: currentRgba, width: 16, height: 16, colorSpace: 'srgb' }) as ImageData);

    const video = createMockVideo({ readyState: 2 });
    const callbacks = new Map<number, () => void>();
    let nextHandle = 1;
    const cancelSpy = vi.fn((handle: number) => {
      callbacks.delete(handle);
    });
    Object.assign(video, {
      requestVideoFrameCallback: vi.fn((cb: () => void) => {
        const handle = nextHandle++;
        callbacks.set(handle, cb);
        return handle;
      }),
      cancelVideoFrameCallback: cancelSpy,
    });

    const videoRef = { current: video };
    const { result, rerender, unmount } = renderHook(
      ({ enabled, streamKey }: { enabled: boolean; streamKey: string | null }) =>
        useVerifiedVideoReady(videoRef, { enabled, streamKey, timeoutMs: 2500 }),
      { initialProps: { enabled: true, streamKey: 'cam-a' } },
    );

    expect(result.current).toBe(false);
    expect(callbacks.size).toBe(1);

    // Next frame is still black/corrupt
    currentRgba = makeSolidRgba(0, 0, 0);
    act(() => {
      const [handle, cb] = [...callbacks.entries()][0]!;
      callbacks.delete(handle);
      cb();
    });
    expect(result.current).toBe(false);
    expect(callbacks.size).toBe(1);

    // Next frame is valid
    currentRgba = makeVariedRgba();
    act(() => {
      const [handle, cb] = [...callbacks.entries()][0]!;
      callbacks.delete(handle);
      cb();
    });
    expect(result.current).toBe(true);

    // Changing streamKey resets readiness and starts a new frame check
    currentRgba = makeSolidRgba(0, 140, 0);
    rerender({ enabled: true, streamKey: 'cam-b' });
    expect(result.current).toBe(false);
    expect(callbacks.size).toBe(1);

    // Unmounting cancels the pending video frame callback
    unmount();
    expect(cancelSpy).toHaveBeenCalledOnce();
    expect(callbacks.size).toBe(0);
  });

  it('clears pending poll timer on unmount without firing after unmount', () => {
    vi.useFakeTimers();

    stubCanvasContext(() => ({ data: makeSolidRgba(0, 140, 0), width: 16, height: 16, colorSpace: 'srgb' }) as ImageData);

    const videoRef = { current: createMockVideo({ readyState: 2 }) };
    const { unmount } = renderHook(() =>
      useVerifiedVideoReady(videoRef, {
        enabled: true,
        streamKey: 'cleanup-cam',
        pollIntervalMs: 80,
        timeoutMs: 2500,
      }),
    );

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('polls at pollIntervalMs when requestVideoFrameCallback is absent and recovers on valid frame', () => {
    vi.useFakeTimers();

    let currentRgba = makeSolidRgba(0, 140, 0);
    stubCanvasContext(() => ({ data: currentRgba, width: 16, height: 16, colorSpace: 'srgb' }) as ImageData);

    const videoRef = { current: createMockVideo({ readyState: 2 }) };

    const { result } = renderHook(() =>
      useVerifiedVideoReady(videoRef, {
        enabled: true,
        streamKey: 'poll-cam',
        pollIntervalMs: 80,
        timeoutMs: 2500,
      }),
    );

    expect(result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(80);
    });
    expect(result.current).toBe(false);

    currentRgba = makeVariedRgba();
    act(() => {
      vi.advanceTimersByTime(80);
    });
    expect(result.current).toBe(true);
  });

  it('falls back to ready when timeoutMs elapses even if frames stay corrupt or unready', () => {
    vi.useFakeTimers();

    stubCanvasContext(() => ({ data: makeSolidRgba(0, 140, 0), width: 16, height: 16, colorSpace: 'srgb' }) as ImageData);

    const videoRef = { current: createMockVideo({ readyState: 1 }) };

    const { result } = renderHook(() =>
      useVerifiedVideoReady(videoRef, {
        enabled: true,
        streamKey: 'timeout-cam',
        timeoutMs: 500,
        pollIntervalMs: 80,
      }),
    );

    expect(result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(499);
    });
    expect(result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(true);
  });

  it('skips canvas reads and stays false until readyState >= 2 and video dimensions are positive', () => {
    vi.useFakeTimers();

    const drawImage = vi.fn();
    const getImageData = vi.fn(
      () => ({ data: makeVariedRgba(), width: 16, height: 16, colorSpace: 'srgb' }) as ImageData,
    );
    const ctx = { drawImage, getImageData } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx);

    const video = createMockVideo({ readyState: 1, videoWidth: 640, videoHeight: 480 });
    const videoRef = { current: video };
    const { result } = renderHook(() =>
      useVerifiedVideoReady(videoRef, { enabled: true, streamKey: 'dims-cam', pollIntervalMs: 80 }),
    );

    expect(result.current).toBe(false);
    expect(drawImage).not.toHaveBeenCalled();
    expect(getImageData).not.toHaveBeenCalled();

    Object.defineProperty(video, 'readyState', { configurable: true, value: 2 });
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 0 });
    act(() => { vi.advanceTimersByTime(80); });
    expect(result.current).toBe(false);
    expect(drawImage).not.toHaveBeenCalled();
    expect(getImageData).not.toHaveBeenCalled();

    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 640 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 0 });
    act(() => { vi.advanceTimersByTime(80); });
    expect(result.current).toBe(false);
    expect(drawImage).not.toHaveBeenCalled();
    expect(getImageData).not.toHaveBeenCalled();

    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 480 });
    act(() => { vi.advanceTimersByTime(80); });
    expect(result.current).toBe(true);
    expect(drawImage).toHaveBeenCalledOnce();
    expect(getImageData).toHaveBeenCalledOnce();
  });

  it('does not run redundant canvas reads after streamKey is verified ready', () => {
    const drawImage = vi.fn();
    const getImageData = vi.fn(
      () => ({ data: makeVariedRgba(), width: 16, height: 16, colorSpace: 'srgb' }) as ImageData,
    );
    const ctx = { drawImage, getImageData } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx);

    const videoRef = { current: createMockVideo({ readyState: 2 }) };
    const { result, rerender } = renderHook(
      ({ streamKey, pollIntervalMs, timeoutMs }: {
        streamKey: string;
        pollIntervalMs: number;
        timeoutMs: number;
      }) =>
        useVerifiedVideoReady(videoRef, {
          enabled: true,
          streamKey,
          pollIntervalMs,
          timeoutMs,
        }),
      { initialProps: { streamKey: 'verified-cam', pollIntervalMs: 80, timeoutMs: 2500 } },
    );

    expect(result.current).toBe(true);
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(getImageData).toHaveBeenCalledTimes(1);

    // Changing timer options for the already-verified streamKey must not re-sample canvas.
    rerender({ streamKey: 'verified-cam', pollIntervalMs: 120, timeoutMs: 3000 });
    expect(result.current).toBe(true);
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(getImageData).toHaveBeenCalledTimes(1);

    // Switching streamKey re-runs verification for the new stream.
    rerender({ streamKey: 'next-cam', pollIntervalMs: 120, timeoutMs: 3000 });
    expect(result.current).toBe(true);
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(getImageData).toHaveBeenCalledTimes(2);
  });
});
