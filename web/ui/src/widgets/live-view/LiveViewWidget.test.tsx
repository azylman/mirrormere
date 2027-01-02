// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, createEvent, act } from '@testing-library/react';
import { LiveViewWidget, parseLiveViewConfig, computeStaggerDelayMs, activeAutoLiveStreams } from './LiveViewWidget';
import { buildTriggerPayload, resolveCamerasStatusUrl } from './liveViewHelpers';
import { useDisplayStore } from '../../store';
import { PaneContext } from '../../carousel/PaneContext';
import { resetDefaultSnapshotCache, defaultSnapshotCache } from '../../video/snapshotCache';
import { defaultPrewarmPool, resetDefaultPrewarmPool } from '../../video/webrtcPrewarm';
import { itemAt } from '../../test-utils/lookup';
import {
  FakeRTCPeerConnection,
  MockMediaStream,
  createFakeTrack,
  installPointerEventPolyfill,
  stubBlobURLs,
  stubPeerConnection,
  stubVideoFrameCanvas,
  type PeerConnectionCapture,
} from '../../test-utils/mediaFakes';
import { renderWidget, seedWidget, widgetMeta } from '../../test-utils/widget';

const WIDGET_ID = 'w-live-1';
const WEBRTC_URL = 'https://cam.example.com/webrtc';
const MOCK_SDP_ANSWER = { sdp: 'v=0\r\no=mock-answer\r\n' };

function seedLiveView(config: Record<string, unknown> = {}) {
  seedWidget(WIDGET_ID, widgetMeta('live-view', config, [3, 2]), {});
}

function liveViewPane(isCurrentPane: boolean, paneIndex = 0) {
  return <PaneContext.Provider value={{ isCurrentPane, paneIndex }}><LiveViewWidget id={WIDGET_ID} type="live-view" /></PaneContext.Provider>;
}

function mockOkFetch(sdpBody = JSON.stringify(MOCK_SDP_ANSWER)) {
  return vi.fn().mockImplementation(async (url: string) => ({
    ok: true,
    status: 200,
    text: async () => (url.includes('webrtc') || url.includes('stream') ? sdpBody : JSON.stringify({ status: 'ok' })),
  }));
}

function stubMediaSize(video: HTMLVideoElement, width = 640, height = 480) {
  Object.defineProperty(video, 'readyState', { configurable: true, value: 2 });
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: width });
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: height });
}

function fireTap(el: Element, x1 = 100, y1 = 100, x2 = 102, y2 = 101, withClick = true) {
  act(() => {
    fireEvent.pointerDown(el, { clientX: x1, clientY: y1 });
    fireEvent.pointerUp(el, { clientX: x2, clientY: y2 });
    if (withClick) fireEvent.click(el);
  });
}

describe('LiveViewWidget helpers', () => {
  describe('parseLiveViewConfig', () => {
    it.each([
      { name: 'null', input: null, fallback: 'default-id', wantId: 'default-id' },
      { name: 'undefined', input: undefined, fallback: 'fallback', wantId: 'fallback' },
      { name: 'primitive', input: 12345, fallback: 'w', wantId: 'w' },
      { name: 'invalid JSON', input: 'invalid-json', fallback: 'w', wantId: 'w' },
    ])('returns defaults when input is $name', ({ input, fallback, wantId }) => {
      expect(parseLiveViewConfig(input, fallback)).toEqual({
        stream_url: '',
        stream_type: 'webrtc',
        fit: 'contain',
        title: 'Live View',
        poster_url: '',
        expand_on_click: true,
        stream_id: wantId,
        priority: 'persistent',
        timeout_seconds: undefined,
        controllable: false,
        control_url: '',
        expand_stream_url: '',
        expand_stream_type: 'webrtc',
        auto_live_on_motion_seconds: undefined,
        max_auto_live_streams: undefined,
      });
    });

    it('parses plain object config with custom properties', () => {
      expect(parseLiveViewConfig({
        stream_url: WEBRTC_URL,
        stream_type: 'hls',
        fit: 'cover',
        title: 'Front Porch',
        poster_url: 'https://stream.example.com/poster.jpg',
        expand_on_click: false,
        stream_id: 'cam-front',
        priority: 'temporary',
        timeout_seconds: 45,
        controllable: true,
        control_url: 'https://stream.example.com/control',
        expand_stream_url: 'https://stream.example.com/high-res',
        expand_stream_type: 'webrtc',
        auto_live_on_motion_seconds: 60,
        max_auto_live_streams: 2,
      })).toMatchObject({
        stream_url: WEBRTC_URL,
        stream_type: 'hls',
        fit: 'cover',
        title: 'Front Porch',
        poster_url: 'https://stream.example.com/poster.jpg',
        expand_on_click: false,
        stream_id: 'cam-front',
        priority: 'temporary',
        timeout_seconds: 45,
        controllable: true,
        control_url: 'https://stream.example.com/control',
        expand_stream_url: 'https://stream.example.com/high-res',
        expand_stream_type: 'webrtc',
        auto_live_on_motion_seconds: 60,
        max_auto_live_streams: 2,
      });
    });

    it.each([false, true])('parses JSON-encoded string (double=%s)', (doubleEncode) => {
      const data = { stream_url: 'https://example.com/mjpeg', stream_type: 'mjpeg', title: 'Driveway' };
      const encoded = doubleEncode ? JSON.stringify(JSON.stringify(data)) : JSON.stringify(data);
      expect(parseLiveViewConfig(encoded, 'id-1')).toMatchObject(data);
    });

    it('normalizes unknown stream_type, fit, blank title, and fallback expand URLs', () => {
      expect(parseLiveViewConfig({
        stream_url: 'https://example.com/live',
        stream_type: 'UNKNOWN_TYPE',
        fit: 'not-cover',
        title: '   ',
      }, 'fallback-widget-id')).toMatchObject({
        stream_type: 'webrtc',
        fit: 'contain',
        title: 'Live View',
        stream_id: 'fallback-widget-id',
        expand_stream_url: 'https://example.com/live',
        expand_stream_type: 'webrtc',
      });
    });

    it.each([
      { input: { timeout_seconds: 0 }, want: undefined },
      { input: { timeout_seconds: -10 }, want: undefined },
      { input: { timeout_seconds: 'abc' }, want: undefined },
      { input: { timeout_seconds: '30' }, want: 30 },
    ])('handles timeout_seconds ($input.timeout_seconds)', ({ input, want }) => {
      expect(parseLiveViewConfig(input).timeout_seconds).toBe(want);
    });

    it.each([
      { input: { stream_type: 'mjpeg' }, r: 15, bg: 300, idx: undefined },
      { input: { stream_type: 'mjpeg', refresh_interval_seconds: 20, background_refresh_interval_seconds: 600, stagger_index: 4 }, r: 20, bg: 600, idx: 4 },
      { input: { stream_type: 'mjpeg', refresh_interval_seconds: 0, background_refresh_interval_seconds: 0 }, r: 0, bg: 0, idx: undefined },
      { input: { stream_type: 'webrtc' }, r: undefined, bg: undefined, idx: undefined },
    ])('parses refresh intervals for %j', ({ input, r, bg, idx }) => {
      const cfg = parseLiveViewConfig(input);
      expect(cfg.refresh_interval_seconds).toBe(r);
      expect(cfg.background_refresh_interval_seconds).toBe(bg);
      expect(cfg.stagger_index).toBe(idx);
    });

    it('computes stagger delay using stagger_index or deterministic id hash', () => {
      expect(computeStaggerDelayMs('cam-nursery', 0, 1600)).toBe(0);
      expect(computeStaggerDelayMs('cam-doorbell', 1, 1600)).toBe(1600);
      expect(computeStaggerDelayMs('cam-driveway', 8, 5000)).toBe(40000);
      const hashed = computeStaggerDelayMs('cam-nursery', undefined, 1600);
      expect(hashed).toBeGreaterThanOrEqual(0);
      expect(hashed).toBeLessThan(9 * 1600);
      expect(hashed % 1600).toBe(0);
    });
  });

  describe('buildTriggerPayload', () => {
    it.each([
      {
        name: 'explicit trimmed poster_url wins',
        stream_url: '/hearth-api/cameras/front/stream',
        stream_type: 'mjpeg',
        poster_url: '  https://cam.example.com/custom-poster.jpg  ',
        want: 'https://cam.example.com/custom-poster.jpg',
      },
      { name: 'finite hearth-api snapshot', stream_url: '/hearth-api/cameras/porch/stream', stream_type: 'mjpeg', want: '/hearth-api/cameras/porch/stream' },
      { name: 'HA camera_proxy snapshot', stream_url: '/api/camera_proxy/camera.porch', stream_type: 'mjpeg', want: '/api/camera_proxy/camera.porch' },
      { name: 'jpg snapshot with query', stream_url: 'https://cam.example.com/snapshot.jpg?quality=high', stream_type: 'mjpeg', want: 'https://cam.example.com/snapshot.jpg?quality=high' },
      { name: 'png snapshot', stream_url: 'https://cam.example.com/latest.png', stream_type: 'mjpeg', want: 'https://cam.example.com/latest.png' },
      { name: 'omitted for continuous mjpeg', stream_url: '/api/camera_proxy_stream/camera.front', stream_type: 'mjpeg', want: undefined },
      { name: 'omitted for webrtc blank poster', stream_url: 'http://localhost:1984/api/webrtc?src=live', stream_type: 'webrtc', poster_url: '   ', want: undefined },
    ])('$name', ({ want, ...input }) => {
      const payload = buildTriggerPayload(parseLiveViewConfig({
        stream_id: 'cam',
        expand_stream_url: 'http://localhost:1984/api/webrtc?src=cam',
        expand_stream_type: 'webrtc',
        ...input,
      }));
      if (want === undefined) {
        expect(payload).not.toHaveProperty('poster_url');
      } else {
        expect(payload.poster_url).toBe(want);
      }
    });
  });

  it.each([
    ['/hearth-api/cameras/front/stream', '/hearth-api/cameras'],
    ['/ingress/hearth-api/cameras/front/stream?t=1#h', '/ingress/hearth-api/cameras'],
    ['https://mirror.local:8443/ingress/hearth-api/camera/stream/front', 'https://mirror.local:8443/ingress/hearth-api/cameras'],
    ['hearth-api/cameras/front/stream', 'hearth-api/cameras'],
    ['http://localhost:1984/api/stream', 'hearth-api/cameras'],
    ['http://localhost:1984/api/stream?ref=hearth-api/camera', 'hearth-api/cameras'],
    ['', 'hearth-api/cameras'],
  ])('resolveCamerasStatusUrl(%s) -> %s', (input, want) => {
    expect(resolveCamerasStatusUrl(input)).toBe(want);
  });
});

describe('LiveViewWidget component', () => {
  installPointerEventPolyfill();
  let pcCapture: PeerConnectionCapture;

  beforeEach(() => {
    vi.useFakeTimers();
    pcCapture = stubPeerConnection();
    globalThis.fetch = mockOkFetch();
  });

  afterEach(() => {
    vi.clearAllTimers();
    resetDefaultSnapshotCache();
    resetDefaultPrewarmPool();
    activeAutoLiveStreams.clear();
  });

  it('renders live view DOM structure without duplicate data-widget-id', () => {
    seedLiveView({ stream_url: WEBRTC_URL, title: 'Backyard', fit: 'cover', poster_url: 'https://cam.example.com/poster.jpg' });
    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');

    const root = container.querySelector('.widget-live-view');
    expect(root?.getAttribute('data-widget-id')).toBeNull();
    expect(root?.getAttribute('data-fit')).toBe('cover');
    expect(root?.getAttribute('data-expand')).toBe('true');
    expect(container.querySelector('.live-view-viewport')).not.toBeNull();
    expect(container.querySelector('video.live-view-media')?.getAttribute('poster')).toBe('https://cam.example.com/poster.jpg');
    const img = container.querySelector('img.live-view-mjpeg') as HTMLImageElement;
    expect(img.getAttribute('alt')).toBe('Backyard');
    expect(img.style.display).toBe('none');
    expect(container.querySelector('.live-view-badge .live-view-dot')).not.toBeNull();
    expect(container.querySelector('.live-view-title')?.textContent).toBe('Backyard');
    expect(container.querySelector('.live-view-spinner [data-size="md"]')).not.toBeNull();
  });

  it('starts WebRTC negotiation and connects ontrack stream (including track-only fallback)', async () => {
    vi.stubGlobal('MediaStream', MockMediaStream);
    seedLiveView({ stream_url: WEBRTC_URL, stream_type: 'webrtc', title: 'Driveway' });
    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');

    await vi.waitFor(() => { expect(pcCapture.last).not.toBeNull(); });
    expect(pcCapture.last?.transceivers).toHaveLength(1);
    expect(itemAt(pcCapture.last?.transceivers, 0).kind).toBe('video');

    await vi.waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(WEBRTC_URL, expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: 'v=0\r\no=mock\r\n',
      }));
    });

    const video = container.querySelector('video.live-view-media') as HTMLVideoElement;
    const playSpy = vi.spyOn(video, 'play').mockResolvedValue(undefined);
    const fakeStream = {} as MediaStream;
    act(() => { pcCapture.last?.ontrack?.({ streams: [fakeStream] }); });
    expect(video.srcObject).toBe(fakeStream);
    expect(playSpy).toHaveBeenCalled();

    const fakeTrack = createFakeTrack('video', 'track-1');
    act(() => { pcCapture.last?.ontrack?.({ streams: [], track: fakeTrack }); });
    expect(video.srcObject).toBeInstanceOf(MockMediaStream);
    expect((video.srcObject as unknown as MockMediaStream).tracks).toContain(fakeTrack);
  });

  it.each([
    { stream_type: 'mjpeg', stream_url: 'https://cam.example.com/mjpeg', title: 'Porch' },
    { stream_type: 'hls', stream_url: 'https://cam.example.com/index.m3u8', title: 'HLS Stream' },
  ])('renders $stream_type stream on the matching element without WebRTC', ({ stream_type, stream_url, title }) => {
    seedLiveView({ stream_url, stream_type, title });
    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const img = container.querySelector('img.live-view-mjpeg') as HTMLImageElement;
    const video = container.querySelector('video.live-view-media') as HTMLVideoElement;
    if (stream_type === 'mjpeg') {
      expect(img.getAttribute('src')).toBe(stream_url);
      expect(img.style.display).toBe('');
      expect(video.style.display).toBe('none');
    } else {
      expect(video.getAttribute('src')).toBe(stream_url);
      expect(video.muted).toBe(true);
      expect(video.volume).toBe(0);
      expect(video.style.display).toBe('');
      expect(img.style.display).toBe('none');
    }
    expect(pcCapture.last).toBeNull();
  });

  it.each(['off-pane', 'hidden', 'video-mode'] as const)('tears down WebRTC decoder on %s and resumes when active', async (reason) => {
    seedLiveView({ stream_url: WEBRTC_URL, stream_type: 'webrtc' });
    const { container, rerender } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    await vi.waitFor(() => { expect(pcCapture.last).not.toBeNull(); });
    const firstPc = pcCapture.last!;

    if (reason === 'off-pane') {
      rerender(liveViewPane(false));
    } else if (reason === 'hidden') {
      act(() => { useDisplayStore.getState().setDocumentVisible(false); });
    } else {
      act(() => {
        useDisplayStore.setState({
          video: { mode: 'video', primary: { id: 'cast', stream_url: 'https://cam.example.com/fs', type: 'webrtc' }, pip: null },
        });
      });
      expect(container.querySelector('.widget-live-view')?.classList.contains('loading')).toBe(false);
    }
    expect(firstPc.closed).toBe(true);

    if (reason === 'off-pane') {
      rerender(liveViewPane(true));
    } else if (reason === 'hidden') {
      act(() => { useDisplayStore.getState().setDocumentVisible(true); });
    } else {
      act(() => { useDisplayStore.setState({ video: { mode: 'widgets', primary: null, pip: null } }); });
    }
    await vi.waitFor(() => {
      expect(pcCapture.last).not.toBe(firstPc);
      expect(pcCapture.last?.closed).toBe(false);
    });
  });

  it('tears down decoders when IntersectionObserver reports non-intersecting', async () => {
    let cb: ((entries: IntersectionObserverEntry[]) => void) | null = null;
    class MockIO {
      constructor(fn: (entries: IntersectionObserverEntry[]) => void) { cb = fn; }
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
    }
    vi.stubGlobal('IntersectionObserver', MockIO);
    seedLiveView({ stream_url: WEBRTC_URL, stream_type: 'webrtc' });
    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const root = container.querySelector('.widget-live-view')!;

    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(pcCapture.last).toBeNull();

    act(() => { cb?.([{ target: root, isIntersecting: true } as unknown as IntersectionObserverEntry]); });
    await vi.waitFor(() => { expect(pcCapture.last).not.toBeNull(); });
    const activePc = pcCapture.last!;

    act(() => { cb?.([{ target: root, isIntersecting: false } as unknown as IntersectionObserverEntry]); });
    expect(activePc.closed).toBe(true);
  });

  it('handles tap-to-wake, trigger payload fields, safety timer reset, and unmount cleanup', async () => {
    seedLiveView({
      stream_url: 'https://cam.example.com/stream',
      stream_type: 'webrtc',
      stream_id: 'front-door',
      controllable: true,
      control_url: 'https://cam.example.com/control',
      priority: 'temporary',
      timeout_seconds: 45,
    });
    const { container, unmount } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const root = container.querySelector('.widget-live-view')!;

    fireTap(root);
    expect(root.classList.contains('loading')).toBe(true);
    expect(globalThis.fetch).toHaveBeenCalledWith('https://cam.example.com/control', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ id: 'front-door', action: 'wake' }),
    }));
    expect(globalThis.fetch).toHaveBeenCalledWith('api/video/trigger', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        id: 'front-door',
        stream_url: 'https://cam.example.com/stream',
        type: 'webrtc',
        priority: 'temporary',
        controllable: true,
        control_url: 'https://cam.example.com/control',
        timeout_seconds: 45,
      }),
    }));

    act(() => { vi.advanceTimersByTime(400); fireEvent.click(root); });
    expect(root.classList.contains('loading')).toBe(true);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(root.classList.contains('loading')).toBe(false);

    // Unmount while loading is active cancels safety timer cleanly.
    act(() => { fireEvent.click(root); });
    unmount();
    act(() => { vi.advanceTimersByTime(2500); });
  });

  it('omits zero timeout_seconds and honors expand_stream_url/type', () => {
    seedLiveView({
      stream_url: 'https://cam.example.com/ambient',
      expand_stream_url: 'https://cam.example.com/hq',
      expand_stream_type: 'hls',
      timeout_seconds: 0,
    });
    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    act(() => { fireEvent.click(container.querySelector('.widget-live-view')!); });
    expect(globalThis.fetch).toHaveBeenCalledWith('api/video/trigger', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        id: WIDGET_ID,
        stream_url: 'https://cam.example.com/hq',
        type: 'hls',
        priority: 'persistent',
        controllable: false,
        control_url: '',
      }),
    }));
  });

  it.each([
    { name: 'drag gesture (hypot >= 15)', cfg: {}, coords: [0, 0, 20, 20] as const },
    { name: 'expand_on_click false', cfg: { expand_on_click: false }, coords: null },
  ])('ignores tap when $name', ({ cfg, coords }) => {
    seedLiveView({ stream_url: 'https://cam.example.com/stream', ...cfg });
    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const root = container.querySelector('.widget-live-view')!;
    if (coords) {
      fireTap(root, ...coords);
    } else {
      expect(root.getAttribute('data-expand')).toBe('false');
      act(() => { fireEvent.click(root); });
    }
    expect(globalThis.fetch).not.toHaveBeenCalledWith('api/video/trigger', expect.anything());
    expect(root.classList.contains('loading')).toBe(false);
  });

  it.each([
    { name: 'trigger network rejection', url: 'api/video/trigger', mode: 'reject' as const, warn: null as string | null },
    { name: 'trigger HTTP 500', url: 'api/video/trigger', mode: '500' as const, warn: 'Trigger failed for' },
    { name: 'wake action rejection', url: 'https://cam.example.com/wake', mode: 'reject' as const, warn: 'Wake action failed:' },
  ])('handles $name gracefully', async ({ url, mode, warn }) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    globalThis.fetch = vi.fn().mockImplementation((reqUrl: string) => {
      if (reqUrl === url) {
        return mode === 'reject'
          ? Promise.reject(new Error('boom'))
          : Promise.resolve(new Response('Internal Server Error', { status: 500 }));
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    seedLiveView({ stream_url: 'https://cam.example.com/stream', controllable: true, control_url: 'https://cam.example.com/wake' });
    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const root = container.querySelector('.widget-live-view')!;
    await act(async () => { fireEvent.click(root); });
    if (mode !== 'reject' || url === 'api/video/trigger') {
      expect(root.classList.contains('loading')).toBe(false);
    }
    if (warn !== null) {
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(warn), expect.any(Error));
    }
  });

  it('extracts tap coordinates from touch changedTouches and handles NaN coordinates', () => {
    Object.defineProperty(Object.prototype, 'changedTouches', {
      get() { return this.nativeEvent?.changedTouches; },
      configurable: true,
    });
    try {
      seedLiveView({ stream_url: 'https://cam.example.com/stream' });
      const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
      const root = container.querySelector('.widget-live-view')!;

      const dispatchTouch = (type: 'pointerDown' | 'pointerUp', x: number, y: number) => {
        const evt = createEvent[type](root);
        Object.defineProperty(evt, 'changedTouches', { value: [{ clientX: x, clientY: y }] });
        fireEvent(root, evt);
      };

      act(() => { dispatchTouch('pointerDown', 100, 100); dispatchTouch('pointerUp', 102, 101); fireEvent.click(root); });
      expect(globalThis.fetch).toHaveBeenCalledWith('api/video/trigger', expect.anything());
      act(() => { vi.advanceTimersByTime(2000); });
      vi.mocked(globalThis.fetch).mockClear();

      act(() => { dispatchTouch('pointerDown', 10, 10); dispatchTouch('pointerUp', 50, 50); fireEvent.click(root); });
      expect(globalThis.fetch).not.toHaveBeenCalledWith('api/video/trigger', expect.anything());
    } finally {
      // @ts-expect-error clean up prototype getter
      delete Object.prototype.changedTouches;
    }

    seedLiveView({ stream_url: 'https://cam.example.com/stream' });
    const badRender = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const badRoot = badRender.container.querySelector('.widget-live-view')!;
    vi.mocked(globalThis.fetch).mockClear();
    const badDown = createEvent.pointerDown(badRoot);
    Object.defineProperties(badDown, { clientX: { value: NaN }, clientY: { value: NaN } });
    fireEvent(badRoot, badDown);
    const badUp = createEvent.pointerUp(badRoot);
    Object.defineProperties(badUp, { clientX: { value: NaN }, clientY: { value: NaN } });
    fireEvent(badRoot, badUp);
    // NaN coordinates fall back to null so handlePointerUp treats the gesture as a tap.
    expect(globalThis.fetch).toHaveBeenCalledWith('api/video/trigger', expect.anything());
    expect(badRoot.classList.contains('loading')).toBe(true);
  });

  it('waits for ICE gathering completion or 500ms timeout before sending SDP offer', async () => {
    pcCapture = stubPeerConnection((pc) => { pc.iceGatheringState = 'gathering'; });
    seedLiveView({ stream_url: WEBRTC_URL, stream_type: 'webrtc' });
    const first = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');

    await vi.waitFor(() => { expect(pcCapture.last?.listeners.icegatheringstatechange?.length).toBe(1); });
    expect(globalThis.fetch).not.toHaveBeenCalledWith(WEBRTC_URL, expect.anything());
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValueOnce(new Error('autoplay blocked'));

    act(() => {
      pcCapture.last!.dispatchEvent('icegatheringstatechange');
      pcCapture.last!.iceGatheringState = 'complete';
      pcCapture.last!.dispatchEvent('icegatheringstatechange');
    });
    await vi.waitFor(() => { expect(globalThis.fetch).toHaveBeenCalledWith(WEBRTC_URL, expect.anything()); });
    first.unmount();

    // 500ms timeout fallback when complete never fires.
    pcCapture.reset();
    vi.mocked(globalThis.fetch).mockClear();
    renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    await act(async () => { await vi.advanceTimersByTimeAsync(16); });
    expect(pcCapture.last).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(499); });
    expect(globalThis.fetch).not.toHaveBeenCalledWith(WEBRTC_URL, expect.anything());
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(globalThis.fetch).toHaveBeenCalledWith(WEBRTC_URL, expect.anything());
  });

  it('defers WebRTC startup via requestIdleCallback (250ms timeout) and setTimeout fallback, cancelling on unmount', async () => {
    const callbacks = new Map<number, IdleRequestCallback>();
    let nextId = 1;
    const ric = vi.fn((cb: IdleRequestCallback) => { const id = nextId++; callbacks.set(id, cb); return id; });
    const cic = vi.fn((id: number) => { callbacks.delete(id); });
    vi.stubGlobal('requestIdleCallback', ric);
    vi.stubGlobal('cancelIdleCallback', cic);

    seedLiveView({ stream_url: WEBRTC_URL, stream_type: 'webrtc' });
    const first = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    expect(ric).toHaveBeenCalledWith(expect.any(Function), { timeout: 250 });
    expect(pcCapture.last).toBeNull();
    const staleCb = [...callbacks.values()][0]!;
    first.unmount();
    expect(cic).toHaveBeenCalledWith(1);
    act(() => { staleCb({ didTimeout: false, timeRemaining: () => 50 }); });
    expect(pcCapture.last).toBeNull();

    renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    act(() => { [...callbacks.values()][0]!({ didTimeout: false, timeRemaining: () => 50 }); });
    await vi.waitFor(() => { expect(pcCapture.last).not.toBeNull(); });

    // Also verify setTimeout fallback cancellation when requestIdleCallback is absent.
    vi.unstubAllGlobals();
    pcCapture = stubPeerConnection();
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const fallback = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    expect(pcCapture.last).toBeNull();
    const idx = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 16);
    expect(idx).toBeGreaterThanOrEqual(0);
    const timerId = setTimeoutSpy.mock.results[idx]?.value;
    fallback.unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(timerId);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(pcCapture.last).toBeNull();
  });

  it('handles WebRTC SDP failure and missing RTCPeerConnection', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    globalThis.fetch = vi.fn().mockImplementation((url: string) =>
      Promise.resolve(new Response(url.includes('webrtc-err') ? 'Server Error' : '{}', { status: url.includes('webrtc-err') ? 500 : 200 })),
    );
    seedLiveView({ stream_url: 'https://cam.example.com/webrtc-err', stream_type: 'webrtc' });
    const errRender = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    await vi.waitFor(() => { expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('WebRTC negotiation error'), expect.any(Error)); });
    errRender.unmount();

    vi.stubGlobal('RTCPeerConnection', undefined);
    seedLiveView({ stream_url: WEBRTC_URL, stream_type: 'webrtc' });
    expect(renderWidget(LiveViewWidget, WIDGET_ID, 'live-view').container.querySelector('.widget-live-view')).not.toBeNull();
  });

  it('does not create RTCPeerConnection when mounted in fullscreen video mode', async () => {
    useDisplayStore.setState({ video: { mode: 'video', primary: null, pip: null } });
    seedLiveView({ stream_url: WEBRTC_URL, stream_type: 'webrtc' });
    renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(pcCapture.last).toBeNull();
  });

  it.each(['ice', 'sdp-fetch', 'sdp-text', 'set-remote'] as const)('closes RTCPeerConnection and aborts continuation if stopped during %s', async (stage) => {
    if (stage === 'ice') {
      pcCapture = stubPeerConnection((pc) => { pc.iceGatheringState = 'gathering'; });
    }
    const pending: { resolve: (() => void) | null } = { resolve: null };
    if (stage === 'sdp-fetch') {
      globalThis.fetch = vi.fn().mockImplementation((url: string) =>
        url === WEBRTC_URL ? new Promise<Response>((r) => { pending.resolve = () => { r(new Response('v=0\r\n', { status: 200 })); }; }) : Promise.resolve(new Response('{}', { status: 200 })),
      );
    } else if (stage === 'sdp-text') {
      globalThis.fetch = vi.fn().mockImplementation((url: string) =>
        url === WEBRTC_URL ? Promise.resolve({ ok: true, status: 200, text: () => new Promise<string>((r) => { pending.resolve = () => { r('v=0\r\nanswer'); }; }) }) : Promise.resolve(new Response('{}', { status: 200 })),
      );
    }

    seedLiveView({ stream_url: WEBRTC_URL, stream_type: 'webrtc' });
    const { container, rerender, unmount } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const video = container.querySelector('video.live-view-media') as HTMLVideoElement;
    const playSpy = vi.spyOn(video, 'play').mockResolvedValue(undefined);
    await vi.waitFor(() => { expect(pcCapture.last).not.toBeNull(); });
    const pc = pcCapture.last!;
    const setRemoteSpy = stage === 'set-remote'
      ? vi.spyOn(pc, 'setRemoteDescription').mockImplementation(() => new Promise<void>((r) => { pending.resolve = r; }))
      : vi.spyOn(pc, 'setRemoteDescription');

    if (stage === 'ice') {
      await vi.waitFor(() => { expect(pc.listeners.icegatheringstatechange?.length).toBe(1); });
    } else {
      await vi.waitFor(() => { expect(pending.resolve).not.toBeNull(); });
    }

    if (stage === 'set-remote') {
      // Deactivate while keeping <video> mounted so videoRef.current stays live and only isStale() suppresses play().
      rerender(liveViewPane(false));
    } else {
      unmount();
    }
    expect(pc.closed).toBe(true);
    await act(async () => {
      pending.resolve?.();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });

    if (stage === 'ice') {
      expect(globalThis.fetch).not.toHaveBeenCalledWith(WEBRTC_URL, expect.anything());
    } else if (stage === 'sdp-fetch' || stage === 'sdp-text') {
      expect(setRemoteSpy).not.toHaveBeenCalled();
    } else {
      expect(container.querySelector('video.live-view-media')).toBe(video);
      expect(playSpy).not.toHaveBeenCalled();
    }
  });

  it('staggers on-screen mjpeg refresh and preserves img.src off-pane into 5-minute background refresh', async () => {
    const blobs = stubBlobURLs('blob:snap');
    const fetchMock = vi.fn().mockImplementation(async () => new Response(`jpeg-${blobs.count + 1}`, { status: 200 }));
    globalThis.fetch = fetchMock;

    seedLiveView({
      stream_url: '/hearth-api/cameras/doorbell/stream',
      stream_type: 'mjpeg',
      title: 'Doorbell',
      refresh_interval_seconds: 15,
      background_refresh_interval_seconds: 300,
      stagger_index: 2,
    });
    const { container, rerender } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const img = container.querySelector('img.live-view-mjpeg') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/hearth-api/cameras/doorbell/stream');

    await act(async () => { vi.advanceTimersByTime(3100); });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => { vi.advanceTimersByTime(150); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/^\/hearth-api\/cameras\/doorbell\/stream\?t=\d+$/);
    expect(img.getAttribute('src')).toBe('blob:snap-1');

    await act(async () => { vi.advanceTimersByTime(15000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(img.getAttribute('src')).toBe('blob:snap-2');

    rerender(liveViewPane(false));
    expect(img.getAttribute('src')).toBe('blob:snap-2');
    await act(async () => { vi.advanceTimersByTime(10000 + 299000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(img.getAttribute('src')).toBe('blob:snap-3');
  });

  it('appends &t= for query-string URLs off-pane and disables timers when intervals are 0', async () => {
    stubBlobURLs('blob:nursery');
    const fetchMock = vi.fn().mockImplementation(async () => new Response('jpeg', { status: 200 }));
    globalThis.fetch = fetchMock;

    seedLiveView({ stream_url: '/hearth-api/cameras/nursery_cam/stream?quality=high', stream_type: 'mjpeg', stagger_index: 0 });
    const first = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view', { pane: { isCurrentPane: false, paneIndex: 1 } });
    const firstImg = first.container.querySelector('img.live-view-mjpeg') as HTMLImageElement;
    expect(firstImg.getAttribute('src')).toBe('/hearth-api/cameras/nursery_cam/stream?quality=high');
    await act(async () => { vi.advanceTimersByTime(300000); });
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/^\/hearth-api\/cameras\/nursery_cam\/stream\?quality=high&t=\d+$/);
    expect(firstImg.getAttribute('src')).toBe('blob:nursery-1');
    first.unmount();

    seedLiveView({ stream_url: '/hearth-api/cameras/doorbell/stream', stream_type: 'mjpeg', refresh_interval_seconds: 0, background_refresh_interval_seconds: 0, stagger_index: 1 });
    const second = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const secondImg = second.container.querySelector('img.live-view-mjpeg') as HTMLImageElement;
    act(() => { vi.advanceTimersByTime(120000); });
    expect(secondImg.getAttribute('src')).toBe('/hearth-api/cameras/doorbell/stream');
    second.rerender(liveViewPane(false));
    act(() => { vi.advanceTimersByTime(600000); });
    expect(secondImg.getAttribute('src')).toBe('/hearth-api/cameras/doorbell/stream');
  });

  it('pauses on-screen mjpeg refresh after 5-minute idle timeout and selects screen 0 when idle_timeout_seconds is set', async () => {
    const blobs = stubBlobURLs('blob:idle');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(`jpeg-${blobs.count + 1}`, { status: 200 }));
    useDisplayStore.setState((s) => ({ ...s, screen: { ...s.screen, currentScreen: 1 } }));
    seedLiveView({ stream_url: '/hearth-api/cameras/nursery_cam/stream', stream_type: 'mjpeg', refresh_interval_seconds: 30, background_refresh_interval_seconds: 0, stagger_index: 0 });

    const { container, unmount } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view', { pane: { isCurrentPane: true, paneIndex: 1 } });
    const img = container.querySelector('img.live-view-mjpeg') as HTMLImageElement;

    await act(async () => { vi.advanceTimersByTime(240_000); });
    act(() => { fireEvent.pointerDown(window); });
    await act(async () => { vi.advanceTimersByTime(240_000); });
    expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
    expect(img.getAttribute('src')).toMatch(/^blob:idle-\d+$/);

    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
    expect(fetchMock).not.toHaveBeenCalledWith('api/screen/select', expect.anything());
    const srcAtIdle = img.getAttribute('src');
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(img.getAttribute('src')).toBe(srcAtIdle);

    unmount();
    seedLiveView({ stream_url: '/hearth-api/cameras/nursery_cam/stream', stream_type: 'mjpeg', idle_timeout_seconds: 120, stagger_index: 0 });
    renderWidget(LiveViewWidget, WIDGET_ID, 'live-view', { pane: { isCurrentPane: true, paneIndex: 1 } });
    await act(async () => { vi.advanceTimersByTime(119_000); });
    expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
    await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(useDisplayStore.getState().screen.currentScreen).toBe(0);
    expect(fetchMock).toHaveBeenCalledWith('api/screen/select', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ screen_index: 0 }),
    }));
  });

  it('promotes mjpeg stream to inline WebRTC on auto_live and falls back after 60s of calm', async () => {
    const cameraPayload = { cameras: [{ id: 'front', stream_url: '/hearth-api/cameras/front/stream', auto_live: true, last_event_epoch: Math.ceil(Date.now() / 1000) }] };
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(url === '/hearth-api/cameras' ? cameraPayload : MOCK_SDP_ANSWER),
    }));

    seedLiveView({
      stream_id: 'front',
      stream_url: '/hearth-api/cameras/front/stream',
      stream_type: 'mjpeg',
      expand_stream_url: 'http://localhost:1984/api/webrtc?src=front',
      expand_stream_type: 'webrtc',
      auto_live_on_motion_seconds: 60,
      max_auto_live_streams: 2,
      refresh_interval_seconds: 0,
      background_refresh_interval_seconds: 0,
    });

    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const video = container.querySelector('video.live-view-media') as HTMLVideoElement;
    const img = container.querySelector('img.live-view-mjpeg') as HTMLImageElement;

    await vi.waitFor(() => {
      expect(video.style.display).toBe('');
      expect(img.style.display).toBe('none');
      expect(pcCapture.last).not.toBeNull();
    });
    await vi.waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith('http://localhost:1984/api/webrtc?src=front', expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/sdp' } }));
    });
    const promotedPc = pcCapture.last!;

    // Non-OK polls are ignored while calm timer runs to the 60s deadline.
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503, text: async () => '' });
    await act(async () => { vi.advanceTimersByTime(59_000); });
    expect(video.style.display).toBe('');
    expect(promotedPc.closed).toBe(false);

    await act(async () => { vi.advanceTimersByTime(2_000); });
    await vi.waitFor(() => {
      expect(video.style.display).toBe('none');
      expect(img.style.display).toBe('');
      expect(promotedPc.closed).toBe(true);
    });
  });

  it('clears continuous MJPEG img.src when off-pane, hidden, or idle while preserving finite snapshots and skipping ?t= rewrites', async () => {
    seedLiveView({ stream_url: '/api/camera_proxy_stream/camera.front', stream_type: 'mjpeg', title: 'Continuous Cam' });
    const { container, rerender, unmount } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const img = container.querySelector('img.live-view-mjpeg') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/api/camera_proxy_stream/camera.front');

    rerender(liveViewPane(false));
    expect(img.getAttribute('src')).toBeNull();
    rerender(liveViewPane(true));
    expect(img.getAttribute('src')).toBe('/api/camera_proxy_stream/camera.front');
    act(() => { useDisplayStore.getState().setDocumentVisible(false); });
    expect(img.getAttribute('src')).toBeNull();
    act(() => { useDisplayStore.getState().setDocumentVisible(true); });
    act(() => { vi.advanceTimersByTime(300_000); });
    expect(img.getAttribute('src')).toBeNull();
    act(() => { fireEvent.pointerDown(window); });

    for (const url of ['/hearth-api/cameras/porch/stream', '/api/camera_proxy/camera.front']) {
      seedLiveView({ stream_url: url, stream_type: 'mjpeg', title: 'Snapshot Cam', stagger_index: 0 });
      rerender(liveViewPane(true));
      expect(img.getAttribute('src')).toBe(url);
      rerender(liveViewPane(false));
      expect(img.getAttribute('src')).toBe(url);
      act(() => { useDisplayStore.getState().setDocumentVisible(false); });
      expect(img.getAttribute('src')).toBe(url);
      act(() => { useDisplayStore.getState().setDocumentVisible(true); });
      rerender(liveViewPane(true));
      act(() => { vi.advanceTimersByTime(300_000); });
      expect(img.getAttribute('src')).toContain(url);
      act(() => { fireEvent.pointerDown(window); });
    }
    unmount();

    stubBlobURLs('blob:porch');
    const fetchMock = vi.fn().mockImplementation(async () => new Response('jpeg', { status: 200 }));
    globalThis.fetch = fetchMock;
    for (const url of ['/api/camera_proxy_stream/camera.front', 'https://cam.example.com/mjpeg']) {
      seedLiveView({ stream_url: url, stream_type: 'mjpeg', stagger_index: 0 });
      const res = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
      await act(async () => { vi.advanceTimersByTime(30_000); });
      expect(res.container.querySelector('img.live-view-mjpeg')?.getAttribute('src')).toBe(url);
      res.unmount();
    }
    expect(fetchMock).not.toHaveBeenCalled();

    seedLiveView({ stream_url: '/hearth-api/cameras/porch/stream', stream_type: 'mjpeg', stagger_index: 0 });
    const snap = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    await act(async () => { vi.advanceTimersByTime(16_000); });
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/^\/hearth-api\/cameras\/porch\/stream\?t=\d+$/);
    expect(snap.container.querySelector('img.live-view-mjpeg')?.getAttribute('src')).toBe('blob:porch-1');
  });

  it('enforces max_auto_live_streams concurrency cap of 2 when 3 widgets receive motion and demotes on off-pane', async () => {
    const nowEpoch = Math.floor(Date.now() / 1000);
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(
        url === '/hearth-api/cameras'
          ? {
              cameras: [
                { id: 'cam1', auto_live: true, last_event_epoch: nowEpoch - 20 },
                { id: 'unmatched_id', snapshot_url: '/hearth-api/cameras/alias2/stream', last_event_epoch: nowEpoch - 10 },
                { id: 'cam3', auto_live: true },
              ],
            }
          : MOCK_SDP_ANSWER,
      ),
    }));

    const mkCamEntry = (sid: string) => ({
      meta: widgetMeta('live-view', {
        stream_id: sid, stream_url: `/hearth-api/cameras/${sid}/stream`, stream_type: 'mjpeg',
        expand_stream_url: 'http://localhost:1984/api/webrtc?src=front', auto_live_on_motion_seconds: 60,
        max_auto_live_streams: 2, refresh_interval_seconds: 0, background_refresh_interval_seconds: 0,
      }, [3, 2]),
      data: {}, state: 'ready' as const, timestamp: '2026-10-31T12:00:00Z',
    });

    useDisplayStore.setState({
      widgets: { 'w-cam-1': mkCamEntry('cam1'), 'w-cam-2': mkCamEntry('alias2'), 'w-cam-3': mkCamEntry('cam3') },
    });

    const threeWidgets = (isCurrentPane: boolean) => (
      <PaneContext.Provider value={{ isCurrentPane, paneIndex: 0 }}>
        <div>
          <LiveViewWidget id="w-cam-1" type="live-view" />
          <LiveViewWidget id="w-cam-2" type="live-view" />
          <LiveViewWidget id="w-cam-3" type="live-view" />
        </div>
      </PaneContext.Provider>
    );
    const { container, rerender } = render(threeWidgets(true));

    await vi.waitFor(() => {
      expect(activeAutoLiveStreams.size).toBe(2);
      const videos = Array.from(container.querySelectorAll<HTMLVideoElement>('video.live-view-media'));
      expect(videos.filter((v) => v.style.display === '')).toHaveLength(2);
      expect(itemAt(videos, 0).style.display).toBe('none');
    });

    expect(activeAutoLiveStreams.has('w-cam-2')).toBe(true);
    expect(activeAutoLiveStreams.has('w-cam-3')).toBe(true);
    expect(activeAutoLiveStreams.has('w-cam-1')).toBe(false);

    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(activeAutoLiveStreams.size).toBe(2);
    expect(activeAutoLiveStreams.has('w-cam-1')).toBe(false);

    rerender(threeWidgets(false));
    expect(activeAutoLiveStreams.size).toBe(0);
  });

  it.each([
    ['/ingress/hearth-api/cameras/front/stream', '/ingress/hearth-api/cameras'],
    ['http://localhost:1984/api/stream?src=front', 'hearth-api/cameras'],
  ])('polls %s -> %s for auto_live camera status', async (streamUrl, expected) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '{"cameras":[]}' });
    globalThis.fetch = fetchMock;
    seedLiveView({ stream_id: 'front', stream_url: streamUrl, stream_type: 'mjpeg', auto_live_on_motion_seconds: 60 });
    renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(expected, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });
  });

  it('seeds snapshot img from defaultSnapshotCache and preserves last-good frame on refresh failures', async () => {
    stubBlobURLs('blob:seeded');
    const url = '/hearth-api/cameras/patio/stream';
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('ok-bytes', { status: 200 }))
      .mockResolvedValueOnce(new Response('fail', { status: 500 }))
      .mockRejectedValueOnce(new Error('offline'));
    await defaultSnapshotCache.refresh(url);

    seedLiveView({ stream_url: url, stream_type: 'mjpeg', refresh_interval_seconds: 10, stagger_index: 0 });
    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const img = container.querySelector('img.live-view-mjpeg') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('blob:seeded-1');
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(img.getAttribute('src')).toBe('blob:seeded-1');
  });

  it('prewarms WebRTC only on confirmed tap inside triggerExpand (never pointerdown/drag) and clears pool when hidden', () => {
    const prewarmSpy = vi.spyOn(defaultPrewarmPool, 'prewarm').mockImplementation(() => {});
    const clearSpy = vi.spyOn(defaultPrewarmPool, 'clear');

    seedLiveView({
      stream_url: '/hearth-api/cameras/entry/stream',
      stream_type: 'mjpeg',
      expand_stream_url: 'http://localhost:1984/api/webrtc?src=entry',
      expand_stream_type: 'webrtc',
    });
    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const root = container.querySelector('.widget-live-view')!;

    act(() => { fireEvent.pointerDown(root, { clientX: 10, clientY: 10 }); });
    expect(prewarmSpy).not.toHaveBeenCalled();

    fireTap(root, 10, 10, 60, 60);
    expect(prewarmSpy).not.toHaveBeenCalled();

    fireTap(root, 10, 10, 12, 11, false);
    expect(prewarmSpy).toHaveBeenCalledOnce();
    expect(prewarmSpy).toHaveBeenCalledWith('http://localhost:1984/api/webrtc?src=entry');

    act(() => { useDisplayStore.getState().setDocumentVisible(false); });
    expect(clearSpy).toHaveBeenCalled();
  });

  it('claims prewarmed WebRTC connection on auto_live and keeps cached snapshot visible until frame is verified', async () => {
    stubBlobURLs('blob:front-cached');
    let frameValid = false;
    stubVideoFrameCanvas(() => frameValid);

    const warmPc = new FakeRTCPeerConnection();
    const warmStream = {} as MediaStream;
    const claimSpy = vi.spyOn(defaultPrewarmPool, 'claim').mockReturnValue({
      url: 'http://localhost:1984/api/webrtc?src=warmcam',
      pc: warmPc as unknown as RTCPeerConnection,
      stream: warmStream,
      createdAt: Date.now(),
    });

    const snapUrl = '/hearth-api/cameras/warmcam/stream';
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) =>
      url.startsWith(snapUrl)
        ? new Response('jpg', { status: 200 })
        : new Response(JSON.stringify({ cameras: [{ id: 'warmcam', stream_url: snapUrl, auto_live: true, last_event_epoch: Math.ceil(Date.now() / 1000) }] }), { status: 200 }),
    );
    await defaultSnapshotCache.refresh(snapUrl);

    seedLiveView({
      stream_id: 'warmcam',
      stream_url: snapUrl,
      stream_type: 'mjpeg',
      expand_stream_url: 'http://localhost:1984/api/webrtc?src=warmcam',
      expand_stream_type: 'webrtc',
      auto_live_on_motion_seconds: 60,
      refresh_interval_seconds: 0,
      background_refresh_interval_seconds: 0,
    });

    const { container } = renderWidget(LiveViewWidget, WIDGET_ID, 'live-view');
    const img = container.querySelector('img.live-view-mjpeg') as HTMLImageElement;
    const video = container.querySelector('video.live-view-media') as HTMLVideoElement;
    stubMediaSize(video);

    await vi.waitFor(() => {
      expect(claimSpy).toHaveBeenCalledWith('http://localhost:1984/api/webrtc?src=warmcam');
      expect(video.srcObject).toBe(warmStream);
    });
    expect(img.style.display).toBe('');
    expect(img.getAttribute('src')).toBe('blob:front-cached-1');
    expect(video.style.opacity).toBe('0');
    expect(pcCapture.last).toBeNull();

    frameValid = true;
    await act(async () => { vi.advanceTimersByTime(80); });
    expect(video.style.opacity).toBe('');
    expect(img.style.display).toBe('none');
  });
});
