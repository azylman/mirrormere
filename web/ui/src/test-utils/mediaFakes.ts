import { vi } from 'vitest';
import { FakeRTCPeerConnection } from './fakeRTCPeerConnection';

export { FakeRTCPeerConnection };

export class MockMediaStream {
  tracks: unknown[] = [];
  constructor(tracks?: unknown[]) {
    if (tracks) this.tracks = [...tracks];
  }
}

export function createFakeTrack(kind = 'video', id = 'track-1'): MediaStreamTrack {
  return { id, kind } as MediaStreamTrack;
}

export interface PeerConnectionCapture {
  readonly last: FakeRTCPeerConnection | null;
  reset(): void;
}

/**
 * Installs a stubbed global RTCPeerConnection that records the most recently constructed instance.
 * Call `configure` to customize each created instance (e.g. initial iceGatheringState or method overrides).
 */
export function stubPeerConnection(configure?: (pc: FakeRTCPeerConnection) => void): PeerConnectionCapture {
  let latest: FakeRTCPeerConnection | null = null;
  class CapturingPC extends FakeRTCPeerConnection {
    constructor() {
      super();
      configure?.(this);
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      latest = this;
    }
  }
  vi.stubGlobal('RTCPeerConnection', CapturingPC);
  return {
    get last() { return latest; },
    reset() { latest = null; },
  };
}

/**
 * Stubs Canvas 2D getContext to return solid green frames while `isValid()` is false
 * and varied RGB frames once `isValid()` flips true (used to verify green-frame guards).
 */
export function stubVideoFrameCanvas(isValid: () => boolean) {
  const green = new Uint8ClampedArray(16 * 16 * 4);
  const valid = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i++) {
    green[i * 4 + 1] = 140;
    green[i * 4 + 3] = 255;
    valid[i * 4] = (i * 17) % 256;
    valid[i * 4 + 1] = (i * 31 + 40) % 256;
    valid[i * 4 + 2] = (i * 53 + 90) % 256;
    valid[i * 4 + 3] = 255;
  }
  return vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    drawImage: vi.fn(),
    getImageData: vi.fn(() => ({
      data: isValid() ? valid : green,
      width: 16,
      height: 16,
      colorSpace: 'srgb',
    })),
  }) as unknown as CanvasRenderingContext2D);
}

/** Stubs URL.createObjectURL / revokeObjectURL with deterministic sequential blob URLs. */
export function stubBlobURLs(prefix = 'blob:snap') {
  let seq = 0;
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `${prefix}-${++seq}`);
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  return { createObjectURL, revokeObjectURL, get count() { return seq; } };
}

export interface DeferredImageStub {
  resolvers: (() => void)[];
  readonly latest: (() => void) | null;
  resolveNext(): void;
  resolveAll(): void;
  clear(): void;
}

/** Stubs global Image with a manually resolvable decode() promise queue. */
export function stubDeferredImage(): DeferredImageStub {
  const resolvers: (() => void)[] = [];
  class MockImage {
    src = '';
    decode() {
      return new Promise<void>((resolve) => { resolvers.push(resolve); });
    }
  }
  vi.stubGlobal('Image', MockImage);
  return {
    resolvers,
    get latest() { return resolvers.at(-1) ?? null; },
    resolveNext() { resolvers.shift()?.(); },
    resolveAll() { while (resolvers.length > 0) resolvers.shift()?.(); },
    clear() { resolvers.length = 0; },
  };
}

export function installPointerEventPolyfill(): void {
  if (typeof window.PointerEvent === 'undefined') {
    // @ts-expect-error polyfill PointerEvent for JSDOM
    window.PointerEvent = class PointerEvent extends MouseEvent {
      pointerId: number;
      width: number;
      height: number;
      pressure: number;
      pointerType: string;
      isPrimary: boolean;
      changedTouches?: { clientX: number; clientY: number }[];

      constructor(type: string, params: PointerEventInit & { changedTouches?: { clientX: number; clientY: number }[] } = {}) {
        super(type, params);
        this.pointerId = params.pointerId ?? 0;
        this.width = params.width ?? 1;
        this.height = params.height ?? 1;
        this.pressure = params.pressure ?? 0;
        this.pointerType = params.pointerType ?? '';
        this.isPrimary = params.isPrimary ?? false;
        if (params.changedTouches) this.changedTouches = params.changedTouches;
      }
    };
  }
}
