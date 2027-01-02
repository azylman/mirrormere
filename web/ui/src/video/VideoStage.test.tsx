import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoSource } from '../sse/types';
import { useDisplayStore } from '../store';
import { flushCompositorPaint, VideoStage } from './VideoStage';
import { defaultSnapshotCache, resetDefaultSnapshotCache } from './snapshotCache';
import { getNormalizedVideoCoordinates } from './coordinates';
import { postTouchEvent } from './api';
import {
  FakeRTCPeerConnection,
  stubBlobURLs,
  stubPeerConnection,
  stubVideoFrameCanvas,
} from '../test-utils/mediaFakes';

function setVideoState(primary: VideoSource | null, pip: VideoSource | null = null, streams?: VideoSource[]) {
  act(() => {
    useDisplayStore.setState({
      video: { mode: 'video', primary, pip, ...(streams ? { streams } : {}) },
    });
  });
}

function exitVideoMode() {
  act(() => {
    useDisplayStore.setState({ video: { mode: 'widgets', primary: null, pip: null } });
  });
}

function setMediaSize(el: HTMLVideoElement | HTMLImageElement, width: number, height: number) {
  if (el instanceof HTMLVideoElement) {
    Object.defineProperty(el, 'readyState', { configurable: true, value: 2 });
    Object.defineProperty(el, 'videoWidth', { configurable: true, value: width });
    Object.defineProperty(el, 'videoHeight', { configurable: true, value: height });
  } else {
    Object.defineProperty(el, 'naturalWidth', { configurable: true, value: width });
    Object.defineProperty(el, 'naturalHeight', { configurable: true, value: height });
  }
}

describe('VideoStage Declarative Suite', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    delete window.videoHUD;
    delete (window as unknown as { carousel?: unknown }).carousel;
    vi.useFakeTimers();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    delete window.videoHUD;
    delete (window as unknown as { carousel?: unknown }).carousel;
    resetDefaultSnapshotCache();
  });

  describe('getNormalizedVideoCoordinates', () => {
    const rect = (width: number, height: number) => ({
      getBoundingClientRect: () => ({ left: 0, top: 0, width, height, right: width, bottom: height }) as DOMRect,
    });

    it.each([
      { name: '16:9 center', event: { clientX: 960, clientY: 540 }, el: { videoWidth: 1920, videoHeight: 1080, ...rect(1920, 1080) }, want: { x: 0.5, y: 0.5 } },
      { name: 'pillarbox center', event: { clientX: 1280, clientY: 540 }, el: { videoWidth: 1920, videoHeight: 1080, ...rect(2560, 1080) }, want: { x: 0.5, y: 0.5 } },
      { name: 'pillarbox left edge', event: { clientX: 320, clientY: 540 }, el: { videoWidth: 1920, videoHeight: 1080, ...rect(2560, 1080) }, want: { x: 0, y: 0.5 } },
      { name: 'pillarbox right edge', event: { clientX: 2240, clientY: 540 }, el: { videoWidth: 1920, videoHeight: 1080, ...rect(2560, 1080) }, want: { x: 1, y: 0.5 } },
      { name: 'letterbox center', event: { clientX: 960, clientY: 720 }, el: { videoWidth: 1920, videoHeight: 1080, ...rect(1920, 1440) }, want: { x: 0.5, y: 0.5 } },
      { name: 'letterbox top edge', event: { clientX: 960, clientY: 180 }, el: { videoWidth: 1920, videoHeight: 1080, ...rect(1920, 1440) }, want: { x: 0.5, y: 0 } },
      { name: 'letterbox bottom edge', event: { clientX: 960, clientY: 1260 }, el: { videoWidth: 1920, videoHeight: 1080, ...rect(1920, 1440) }, want: { x: 0.5, y: 1 } },
      { name: 'clamps outside bounds', event: { clientX: -100, clientY: 2000 }, el: { videoWidth: 1920, videoHeight: 1080, ...rect(1920, 1080) }, want: { x: 0, y: 1 } },
      { name: 'touches array', event: { touches: [{ clientX: 250, clientY: 750 }] }, el: { videoWidth: 1000, videoHeight: 1000, ...rect(1000, 1000) }, want: { x: 0.25, y: 0.75 } },
      { name: 'changedTouches array', event: { changedTouches: [{ clientX: 800, clientY: 200 }] }, el: { videoWidth: 1000, videoHeight: 1000, ...rect(1000, 1000) }, want: { x: 0.8, y: 0.2 } },
      { name: 'null element', event: { clientX: 100, clientY: 100 }, el: null, want: null },
      { name: 'zero bounds', event: { clientX: 100, clientY: 100 }, el: rect(0, 0), want: null },
    ])('$name', ({ event, el, want }) => {
      expect(getNormalizedVideoCoordinates(event, el)).toEqual(want);
    });
  });

  describe('Presentation Mode Switching & Carousel Coordination', () => {
    it('lazy-mounts window.videoHUD on video mode, pauses/resumes carousel, reconciles in place, and cleans up', async () => {
      const mockCarousel = { pause: vi.fn(), resume: vi.fn() };
      (window as unknown as { carousel?: typeof mockCarousel }).carousel = mockCarousel;
      const { container, unmount } = render(<VideoStage />);
      const stageEl = document.getElementById('video-stage')!;

      expect(container.querySelector('#video-primary-slot')).not.toBeNull();
      expect(container.querySelector('#video-pip-slot')).not.toBeNull();
      expect(container.querySelector('#video-hud-overlay')).toBeNull();
      expect(stageEl.classList.contains('hidden')).toBe(true);
      expect(window.videoHUD).toBeUndefined();

      const source: VideoSource = { id: 'cam_a', stream_url: 'http://cam/mjpeg', type: 'mjpeg', title: 'Initial Title' };
      setVideoState(source);
      await act(async () => { await import('./Hud'); });

      expect(stageEl.classList.contains('flex')).toBe(true);
      expect(stageEl.classList.contains('active')).toBe(true);
      expect(mockCarousel.pause).toHaveBeenCalledOnce();
      expect(container.querySelector('#video-hud-overlay')).not.toBeNull();
      expect(window.videoHUD).toBeDefined();

      const img1 = document.getElementById('video-primary-slot')?.querySelector('img');
      setVideoState({ ...source, title: 'Updated Title' });
      expect(document.getElementById('video-primary-slot')?.querySelector('img')).toBe(img1);

      exitVideoMode();
      expect(stageEl.classList.contains('hidden')).toBe(true);
      expect(mockCarousel.resume).toHaveBeenCalledOnce();

      setVideoState(source);
      unmount();
      expect(window.videoHUD).toBeUndefined();
    });
  });

  describe('Multi-Stream Triad & Media Rendering', () => {
    it('mounts MJPEG on img and HLS on unmuted video with immediate spinner dismiss on playing', () => {
      render(<VideoStage />);
      const primarySlot = document.getElementById('video-primary-slot')!;

      setVideoState({ id: 'doorbell', stream_url: 'http://doorbell/stream.mjpg', type: 'mjpeg' });
      expect(primarySlot.querySelector('img')?.src).toBe('http://doorbell/stream.mjpg');
      expect(primarySlot.querySelector('video')).toBeNull();

      setVideoState({ id: 'hls_stream', stream_url: 'http://host/stream.m3u8', type: 'hls' });
      const video = primarySlot.querySelector('video')!;
      expect(video.muted).toBe(false);
      expect(video.classList.contains('opacity-0')).toBe(false);
      act(() => { fireEvent.playing(video); });
      expect(primarySlot.querySelector('.video-stream-spinner.fade-out')).not.toBeNull();
    });

    it('negotiates WebRTC SDP offer/answer and gates reveal behind corrupt green frame guard', async () => {
      stubPeerConnection();
      let sdpPostSent = false;
      window.fetch = vi.fn().mockImplementation(async (_url: string, opts?: RequestInit) => {
        if (opts?.method === 'POST') {
          sdpPostSent = true;
          return { ok: true, status: 200, text: async () => JSON.stringify({ sdp: 'v=0\r\ns=go2rtc_answer' }) };
        }
        return { ok: true, status: 200, text: async () => '' };
      });
      let frameValid = false;
      stubVideoFrameCanvas(() => frameValid);

      render(<VideoStage />);
      setVideoState({ id: 'green_cam', stream_url: 'http://go2rtc/green', type: 'webrtc' });
      const primarySlot = document.getElementById('video-primary-slot')!;
      const video = primarySlot.querySelector('video')!;
      setMediaSize(video, 640, 480);

      await act(async () => { vi.advanceTimersByTime(600); });
      expect(sdpPostSent).toBe(true);

      act(() => { fireEvent.playing(video); fireEvent.loadedData(video); });
      expect(video.classList.contains('opacity-0')).toBe(true);
      const spinner = primarySlot.querySelector('.video-stream-spinner');
      expect(spinner?.getAttribute('role')).toBe('status');
      expect(spinner?.getAttribute('aria-live')).toBe('polite');
      expect(spinner?.querySelector('[data-tone="media"]')).not.toBeNull();

      act(() => { vi.advanceTimersByTime(80); });
      expect(video.classList.contains('opacity-0')).toBe(true);

      frameValid = true;
      act(() => { vi.advanceTimersByTime(80); });
      expect(video.classList.contains('opacity-0')).toBe(false);
      expect(primarySlot.querySelector('.video-stream-spinner.fade-out')).not.toBeNull();
      act(() => { vi.advanceTimersByTime(450); });
      expect(primarySlot.querySelector('.video-stream-spinner')).toBeNull();
    });

    it('renders cached/raw posters until verified ready and isolates poster load errors per slot', async () => {
      stubBlobURLs('blob:poster');
      stubPeerConnection();
      window.fetch = vi.fn().mockImplementation(async (url: string) =>
        url.includes('snapshot') || url.includes('cached-stream')
          ? new Response('jpeg-bytes', { status: 200 })
          : { ok: true, status: 200, text: async () => 'v=0\r\ns=ok' },
      );
      let frameValid = false;
      stubVideoFrameCanvas(() => frameValid);

      const primaryKey = 'http://cam/primary/snapshot.jpg';
      const pipKey = 'http://cam/pip/cached-stream';
      await defaultSnapshotCache.refresh(primaryKey);
      await defaultSnapshotCache.refresh(pipKey);

      render(<VideoStage />);
      setVideoState(
        { id: 'primary_webrtc', stream_url: 'http://go2rtc/primary', poster_url: primaryKey, type: 'webrtc' },
        { id: 'pip_webrtc', stream_url: pipKey, type: 'webrtc' },
      );

      const primarySlot = document.getElementById('video-primary-slot')!;
      const pipSlot = document.getElementById('video-pip-slot')!;
      const pPoster = primarySlot.querySelector('img.video-stream-poster')!;
      expect(pPoster.getAttribute('src')).toBe('blob:poster-1');
      expect(pPoster.getAttribute('alt')).toBe('');
      expect(pPoster.getAttribute('aria-hidden')).toBe('true');
      expect(pPoster.className).toContain('pointer-events-none');
      expect(pipSlot.querySelector('img.video-stream-poster')?.getAttribute('src')).toBe('blob:poster-2');

      const pVideo = primarySlot.querySelector('video')!;
      const pipVideo = pipSlot.querySelector('video')!;
      setMediaSize(pVideo, 640, 480);
      setMediaSize(pipVideo, 640, 480);
      expect(pVideo.classList.contains('opacity-0')).toBe(true);
      expect(pipVideo.classList.contains('opacity-0')).toBe(true);

      frameValid = true;
      act(() => { vi.advanceTimersByTime(80); });
      expect(primarySlot.querySelector('img.video-stream-poster')).toBeNull();
      expect(pipSlot.querySelector('img.video-stream-poster')).toBeNull();
      expect(pVideo.classList.contains('opacity-0')).toBe(false);
      expect(pipVideo.classList.contains('opacity-0')).toBe(false);

      // Raw fallback and error isolation without failing slot; streamKey change resets error state.
      frameValid = false;
      setVideoState(
        { id: 'err_p', stream_url: 'http://go2rtc/err-p', poster_url: 'http://cam/broken-p.jpg', type: 'webrtc' },
        { id: 'err_pip', stream_url: 'http://go2rtc/err-pip', poster_url: 'http://cam/broken-pip.jpg', type: 'webrtc' },
      );
      expect(primarySlot.querySelector('img.video-stream-poster')?.getAttribute('src')).toBe('http://cam/broken-p.jpg');
      act(() => {
        fireEvent.error(primarySlot.querySelector('img.video-stream-poster')!);
        fireEvent.error(pipSlot.querySelector('img.video-stream-poster')!);
      });
      expect(primarySlot.querySelector('img.video-stream-poster')).toBeNull();
      expect(pipSlot.querySelector('img.video-stream-poster')).toBeNull();
      expect(useDisplayStore.getState().video.primary?.id).toBe('err_p');
      expect(useDisplayStore.getState().video.pip?.id).toBe('err_pip');

      setVideoState({ id: 'new_p', stream_url: 'http://go2rtc/new-p', poster_url: 'http://cam/fresh.jpg', type: 'webrtc' });
      expect(primarySlot.querySelector('img.video-stream-poster')?.getAttribute('src')).toBe('http://cam/fresh.jpg');
    });
  });

  describe('Zero-Reparenting PiP Swap & Audio Focus', () => {
    it('swaps PiP and primary without reparenting, moves audio focus, preserves loaded state, and resets on PiP dismiss', () => {
      render(<VideoStage />);
      const stage = document.getElementById('video-stage')!;
      const primarySlot = document.getElementById('video-primary-slot')!;
      const pipSlot = document.getElementById('video-pip-slot')!;

      setVideoState(
        { id: 'p_stream', stream_url: 'http://p/stream.m3u8', type: 'hls' },
        { id: 'pip_stream', stream_url: 'http://pip/stream.m3u8', type: 'hls' },
      );
      const pVideo = primarySlot.querySelector('video')!;
      const pipVideo = pipSlot.querySelector('video')!;
      expect(pipSlot.style.display).toBe('flex');
      expect(pVideo.muted).toBe(false);
      expect(pipVideo.muted).toBe(true);
      expect(pipVideo.volume).toBe(0);

      act(() => { fireEvent.click(pipSlot.querySelector('button.video-pip-hit-target')!); });
      expect(stage.getAttribute('data-swapped')).toBe('true');
      expect(pipVideo.muted).toBe(false);
      expect(pVideo.muted).toBe(true);
      expect(pVideo.volume).toBe(0);

      act(() => { fireEvent.click(primarySlot.querySelector('button.video-pip-hit-target')!); });
      expect(stage.getAttribute('data-swapped')).toBeNull();
      expect(pVideo.muted).toBe(false);
      expect(pipVideo.muted).toBe(true);

      setVideoState({ id: 'p_stream', stream_url: 'http://p/stream.m3u8', type: 'hls' }, null);
      expect(pipSlot.style.display).toBe('none');
      expect(stage.getAttribute('data-swapped')).toBeNull();

      // Loaded MJPEG stream keeps spinner dismissed across swap and unswap.
      setVideoState(
        { id: 'p_swap', stream_url: 'http://p/mjpeg', type: 'mjpeg' },
        { id: 'pip_swap', stream_url: 'http://pip/mjpeg', type: 'mjpeg' },
      );
      act(() => { fireEvent.load(primarySlot.querySelector('img')!); vi.advanceTimersByTime(500); });
      expect(primarySlot.querySelector('.video-stream-spinner')).toBeNull();
      act(() => { fireEvent.click(pipSlot.querySelector('button.video-pip-hit-target')!); });
      expect(primarySlot.querySelector('.video-stream-spinner')).toBeNull();
      act(() => { fireEvent.click(primarySlot.querySelector('button.video-pip-hit-target')!); });
      expect(primarySlot.querySelector('.video-stream-spinner')).toBeNull();
    });
  });

  describe('Watchdog, Reconnect & Fallback Isolation', () => {
    it('auto-reconnects on WebRTC failure and flushes hardware decode buffer on exit', async () => {
      const pcCapture = stubPeerConnection();
      window.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'v=0\r\ns=answer' });

      render(<VideoStage />);
      setVideoState({ id: 'cast', stream_url: 'http://cast/webrtc', type: 'webrtc' });
      await act(async () => { vi.advanceTimersByTime(600); });
      const firstPC = pcCapture.last!;

      act(() => { firstPC.setConnectionState('failed'); });
      await act(async () => { vi.advanceTimersByTime(1100); });
      expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
      expect(firstPC.closed).toBe(true);
      expect(pcCapture.last).not.toBe(firstPC);

      const videoEl = document.querySelector('#video-primary-slot video') as HTMLVideoElement;
      const mockStream = {} as MediaStream;
      act(() => {
        pcCapture.last?.ontrack?.({ streams: [mockStream], track: { kind: 'video' }, receiver: { playoutDelayHint: null } } as unknown as RTCTrackEvent);
      });
      expect(videoEl.srcObject).toBe(mockStream);
      vi.mocked(HTMLMediaElement.prototype.load).mockClear();

      const exitPC = pcCapture.last!;
      exitVideoMode();
      expect(videoEl.srcObject).toBeNull();
      expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(1);
      expect(exitPC.closed).toBe(true);
    });

    it('falls back WebRTC -> HLS -> MJPEG -> widgets when retries are exhausted', async () => {
      class AlwaysFailPC extends FakeRTCPeerConnection {
        override async createOffer(): Promise<RTCSessionDescriptionInit> {
          throw new Error('Offer creation failed');
        }
      }
      vi.stubGlobal('RTCPeerConnection', AlwaysFailPC);

      render(<VideoStage />);
      setVideoState({ id: 'cam_exhaust', stream_url: 'http://cam/webrtc', type: 'webrtc' });
      for (const delay of [0, 1100, 1600, 2400]) {
        await act(async () => { if (delay) vi.advanceTimersByTime(delay); await Promise.resolve(); });
      }

      const primarySlot = document.getElementById('video-primary-slot')!;
      const video = primarySlot.querySelector('video')!;
      await act(async () => { fireEvent.error(video); await Promise.resolve(); });
      const img = primarySlot.querySelector('img')!;
      await act(async () => { fireEvent.error(img); await Promise.resolve(); });
      expect(useDisplayStore.getState().video.mode).toBe('widgets');
      expect(useDisplayStore.getState().video.primary).toBeNull();
    });

    it('handles per-slot failure cascades for primary and PiP streams', () => {
      render(<VideoStage />);
      const stage = document.getElementById('video-stage')!;
      const primarySlot = document.getElementById('video-primary-slot')!;
      const pipSlot = document.getElementById('video-pip-slot')!;

      // 1. Primary fails while swapped -> cleared, pip kept.
      setVideoState({ id: 'p1', stream_url: 'http://p/mjpeg', type: 'mjpeg' }, { id: 'pip1', stream_url: 'http://pip/mjpeg', type: 'mjpeg' });
      act(() => { fireEvent.click(pipSlot.querySelector('button.video-pip-hit-target')!); });
      act(() => { fireEvent.error(primarySlot.querySelector('img')!); });
      expect(useDisplayStore.getState().video.primary).toBeNull();
      expect(useDisplayStore.getState().video.pip?.id).toBe('pip1');
      expect(stage.classList.contains('flex')).toBe(true);

      // 2. Remaining sole PiP fails -> exits to widgets mode.
      act(() => { fireEvent.error(pipSlot.querySelector('img')!); });
      expect(useDisplayStore.getState().video.mode).toBe('widgets');

      // 3. PiP fails while swapped -> unswaps, primary kept.
      setVideoState({ id: 'p2', stream_url: 'http://p', type: 'mjpeg' }, { id: 'pip2', stream_url: 'http://pip-err', type: 'mjpeg' });
      act(() => { fireEvent.click(pipSlot.querySelector('button.video-pip-hit-target')!); });
      expect(stage.dataset.swapped).toBe('true');
      act(() => { fireEvent.error(pipSlot.querySelector('img')!); });
      expect(useDisplayStore.getState().video.pip).toBeNull();
      expect(useDisplayStore.getState().video.primary?.id).toBe('p2');
      expect(stage.dataset.swapped).toBeUndefined();

      // 4. PiP fails while not swapped -> pip cleared, primary kept.
      setVideoState({ id: 'p3', stream_url: 'http://p3', type: 'mjpeg' }, { id: 'pip3', stream_url: 'http://pip3', type: 'mjpeg' });
      act(() => { fireEvent.error(pipSlot.querySelector('img')!); });
      expect(useDisplayStore.getState().video.pip).toBeNull();
      expect(useDisplayStore.getState().video.primary?.id).toBe('p3');
    });

    it('auto-dismisses waking spinner after 12s safety timeout and runs flushCompositorPaint with rAF', () => {
      render(<VideoStage />);
      const primarySlot = document.getElementById('video-primary-slot')!;
      setVideoState({ id: 'p_timeout', stream_url: 'http://p/mjpeg', type: 'mjpeg' });
      act(() => { vi.advanceTimersByTime(10000); });
      expect(primarySlot.querySelector('.video-stream-spinner')).not.toBeNull();
      act(() => { vi.advanceTimersByTime(2450); });
      expect(primarySlot.querySelector('.video-stream-spinner')).toBeNull();

      const rAFSpy = vi.spyOn(window, 'requestAnimationFrame');
      flushCompositorPaint();
      expect(document.getElementById('mm-compositor-heartbeat')).not.toBeNull();
      expect(rAFSpy).toHaveBeenCalled();
    });

    it('falls back to setTimeout frames for flushCompositorPaint when requestAnimationFrame is unavailable', () => {
      vi.stubGlobal('requestAnimationFrame', undefined);
      flushCompositorPaint();
      act(() => { vi.advanceTimersByTime(32); });
      expect(document.getElementById('mm-compositor-heartbeat')?.dataset.flush).toBe('2');
    });
  });

  describe('Touch Forwarding', () => {
    it('dispatches long-press tap, slip cancel, and throttled drag; falls back to /tap', async () => {
      const dispatched: { url: string; body: unknown }[] = [];
      window.fetch = vi.fn().mockImplementation(async (url: string, opts?: RequestInit) => {
        if (opts?.body) dispatched.push({ url, body: JSON.parse(opts.body as string) });
        return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
      });
      document.body.dataset.remoteUrl = 'http://sidecar:8092';
      try {
        render(<VideoStage />);
        setVideoState({ id: 'interactive_cam', stream_url: 'http://cam/mjpeg', type: 'mjpeg', controllable: true });
        const img = document.querySelector('#video-primary-slot img') as HTMLImageElement;
        img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000 }) as DOMRect;
        setMediaSize(img, 1000, 1000);

        act(() => { fireEvent.pointerDown(img, { clientX: 500, clientY: 500, button: 0 }); });
        act(() => { vi.advanceTimersByTime(500); fireEvent.pointerUp(img, { clientX: 505, clientY: 505, button: 0 }); });
        expect(dispatched).toEqual([
          { url: 'http://sidecar:8092/touch', body: { action: 'down', x: 0.5, y: 0.5 } },
          { url: 'http://sidecar:8092/touch', body: { action: 'tap', x: 0.505, y: 0.505 } },
        ]);

        dispatched.length = 0;
        act(() => {
          vi.advanceTimersByTime(400);
          fireEvent.pointerDown(img, { clientX: 500, clientY: 500, button: 0 });
          fireEvent.pointerMove(img, { clientX: 512, clientY: 500 });
          fireEvent.pointerUp(img, { clientX: 512, clientY: 500, button: 0 });
        });
        expect(dispatched.map((d) => (d.body as { action: string }).action)).toEqual(['down', 'up']);

        dispatched.length = 0;
        act(() => { fireEvent.pointerDown(img, { clientX: 100, clientY: 100, button: 0 }); });
        await act(async () => { vi.advanceTimersByTime(35); });
        act(() => { fireEvent.pointerMove(img, { clientX: 300, clientY: 300 }); fireEvent.pointerUp(img, { clientX: 300, clientY: 300 }); });
        expect(dispatched.map((d) => d.body)).toEqual([
          { action: 'down', x: 0.1, y: 0.1 },
          { action: 'move', x: 0.3, y: 0.3 },
          { action: 'up', x: 0.3, y: 0.3 },
        ]);
      } finally {
        delete document.body.dataset.remoteUrl;
      }

      const calls: string[] = [];
      const fallbackFetch = vi.fn().mockImplementation(async (url: string) => {
        calls.push(url);
        if (url.endsWith('/touch')) throw new Error('404');
        return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
      });
      await postTouchEvent('http://sidecar:8092', 'tap', 0.5, 0.5, fallbackFetch);
      expect(calls).toEqual(['http://sidecar:8092/touch', 'http://sidecar:8092/tap']);
    });
  });

  describe('HUD Synchronization', () => {
    it('syncs HUD stream state across swap, PiP dismiss, title update, window remoteUrl fallback, and mode exit', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      window.fetch = fetchMock;
      (window as unknown as { MIRRORMERE_REMOTE_URL?: string }).MIRRORMERE_REMOTE_URL = 'http://window-remote';
      try {
        render(<VideoStage />);
        setVideoState(
          { id: 'primary_stream', stream_url: 'http://p/mjpeg', type: 'mjpeg', title: 'Primary Live' },
          { id: 'pip_stream', stream_url: 'http://pip/mjpeg', type: 'mjpeg', title: 'PiP Live' },
        );
        await act(async () => { await import('./Hud'); });
        const hud = window.videoHUD!;
        expect(hud.activeStream?.id).toBe('primary_stream');
        expect(hud.titleEl?.textContent).toBe('Primary Live');

        fireEvent.click(document.getElementById('video-hud-back-btn')!);
        expect(fetchMock).toHaveBeenCalledWith(
          'http://window-remote/key',
          expect.objectContaining({ body: JSON.stringify({ key: 'back' }) }),
        );

        act(() => { fireEvent.click(document.querySelector('#video-pip-slot button.video-pip-hit-target')!); });
        expect(hud.activeStream?.id).toBe('pip_stream');

        setVideoState({ id: 'primary_stream', stream_url: 'http://p/mjpeg', type: 'mjpeg', title: 'Primary Live' }, null);
        expect(document.getElementById('video-stage')?.dataset.swapped).toBeUndefined();
        expect(hud.activeStream?.id).toBe('primary_stream');

        setVideoState({ id: 'primary_stream', stream_url: 'http://p/mjpeg', type: 'mjpeg', title: 'Updated Movie Title' }, null);
        expect(hud.titleEl?.textContent).toBe('Updated Movie Title');

        exitVideoMode();
        expect(window.videoHUD).toBeUndefined();
      } finally {
        delete (window as unknown as { MIRRORMERE_REMOTE_URL?: string }).MIRRORMERE_REMOTE_URL;
      }
    });
  });

  describe('Aspect-Aware Multi-Camera Stacking', () => {
    it('packs mixed aspect cameras via ResizeObserver without reparenting DOM nodes', () => {
      let resizeCb: ResizeObserverCallback | null = null;
      const disconnectSpy = vi.fn();
      class MockRO {
        constructor(cb: ResizeObserverCallback) { resizeCb = cb; }
        observe() {}
        unobserve() {}
        disconnect() { disconnectSpy(); }
      }
      vi.stubGlobal('ResizeObserver', MockRO);

      const camA: VideoSource = { id: 'driveway', stream_url: 'http://cam/driveway', type: 'hls', title: 'Driveway' };
      const camB: VideoSource = { id: 'doorbell', stream_url: 'http://cam/doorbell', type: 'mjpeg', title: 'Doorbell' };
      const camC: VideoSource = { id: 'backyard', stream_url: 'http://cam/backyard', type: 'hls' };

      const { unmount } = render(<VideoStage />);
      const stage = document.getElementById('video-stage')!;
      setVideoState(camA, null, [camA, camB]);
      expect(stage.dataset.multicam).toBe('true');

      const tileA = document.getElementById('video-stream-slot-driveway')!;
      const tileB = document.getElementById('video-stream-slot-doorbell')!;
      const videoA = tileA.querySelector('video')!;
      const imgB = tileB.querySelector('img')!;
      setMediaSize(videoA, 1920, 1080);
      setMediaSize(imgB, 900, 1200);
      act(() => { fireEvent.loadedMetadata(videoA); fireEvent.load(imgB); });

      act(() => { resizeCb?.([{ contentRect: { width: 1080, height: 1920 } } as ResizeObserverEntry], {} as ResizeObserver); });
      expect(parseFloat(tileB.style.height)).toBeGreaterThan(parseFloat(tileA.style.height));
      expect(tileA.style.width).toBe('100%');

      setMediaSize(videoA, 1080, 1920);
      act(() => { videoA.dispatchEvent(new Event('resize')); });
      act(() => { resizeCb?.([{ contentRect: { width: 1920, height: 1080 } } as ResizeObserverEntry], {} as ResizeObserver); });
      expect(tileA.style.height).toBe('100%');
      expect(tileB.style.height).toBe('100%');

      setVideoState(camA, null, [camA, camB, camC]);
      expect(document.querySelector('#video-stream-slot-driveway video')).toBe(videoA);
      expect(document.querySelector('#video-stream-slot-doorbell img')).toBe(imgB);
      expect(document.getElementById('video-stream-slot-backyard')?.querySelector('.video-tile-badge')?.textContent).toBe('backyard');
      unmount();
      expect(disconnectSpy).toHaveBeenCalledOnce();
    });

    it('focuses/unfocuses tiles, scopes HUD dismiss, isolates per-tile failure, and updates volume_scale', async () => {
      const fetchCalls: string[] = [];
      window.fetch = vi.fn().mockImplementation(async (_url: string, opts?: RequestInit) => {
        fetchCalls.push(String(opts?.body ?? ''));
        return { ok: true, status: 200, text: async () => '{}' };
      });
      act(() => { useDisplayStore.setState({ audio: { volume: 75, muted: false } }); });

      const cam1: VideoSource = { id: 'cam1', stream_url: 'http://cam/1.m3u8', type: 'hls', title: 'Driveway', volume_scale: 0.5 };
      const cam2: VideoSource = { id: 'cam2', stream_url: 'http://cam/2.m3u8', type: 'hls', title: 'Doorbell', muted: true };
      render(<VideoStage />);
      const stage = document.getElementById('video-stage')!;
      setVideoState(cam1, null, [cam1, cam2]);
      await act(async () => { await import('./Hud'); });

      const tile1 = document.getElementById('video-stream-slot-cam1')!;
      const tile2 = document.getElementById('video-stream-slot-cam2')!;
      const v1 = tile1.querySelector('video')!;
      const v2 = tile2.querySelector('video')!;
      expect(v1.volume).toBe(0.3);
      expect(v2.muted).toBe(true);

      setVideoState({ ...cam1, volume_scale: 0.25 }, null, [{ ...cam1, volume_scale: 0.25 }, cam2]);
      expect(v1.volume).toBe(0.15);

      act(() => { window.videoHUD?.handleDismiss?.(); });
      expect(fetchCalls.at(-1)).toBe(JSON.stringify({ id: 'all' }));
      act(() => { vi.advanceTimersByTime(350); });

      const focusBtn2 = tile2.querySelector('button.video-multicam-hit-target')!;
      act(() => { fireEvent.click(focusBtn2); });
      expect(stage.dataset.focusedStream).toBe('cam2');
      expect(tile1.classList.contains('is-obscured')).toBe(true);
      expect(window.audioManager?.mediaElements.has(v1)).toBe(false);
      expect(window.audioManager?.mediaElements.has(v2)).toBe(true);
      expect(v2.volume).toBe(0.6);
      expect(v1.muted).toBe(true);

      act(() => { window.videoHUD?.handleDismiss?.(); });
      expect(fetchCalls.at(-1)).toBe(JSON.stringify({ id: 'cam2' }));

      // Clicking the focused tile again toggles focus off and restores original mute state.
      act(() => { fireEvent.click(focusBtn2); });
      expect(stage.dataset.focusedStream).toBeUndefined();
      expect(tile1.classList.contains('is-obscured')).toBe(false);
      expect(v1.muted).toBe(false);
      expect(v2.muted).toBe(true);

      // Refocus cam2 before failing it so failure-clear of focusedStream is also verified.
      act(() => { fireEvent.click(focusBtn2); });
      expect(stage.dataset.focusedStream).toBe('cam2');

      // Failing cam2 (HLS -> MJPEG fallback -> slot failure) promotes cam1 unmuted in place; failing cam1 exits video mode.
      act(() => { fireEvent.error(v2); });
      act(() => { fireEvent.error(tile2.querySelector('img')!); });
      const afterFail = useDisplayStore.getState().video;
      expect(afterFail.mode).toBe('video');
      expect(afterFail.streams?.map((s) => s.id)).toEqual(['cam1']);
      expect(afterFail.primary?.id).toBe('cam1');
      expect(afterFail.primary?.muted).toBe(false);
      expect(v1.muted).toBe(false);
      expect(stage.dataset.focusedStream).toBeUndefined();
      expect(stage.dataset.multicam).toBeUndefined();
      expect(tile1.style.width).toBe('100%');
      expect(tile1.style.height).toBe('100%');
      expect(tile1.querySelector('button.video-multicam-hit-target')).toBeNull();
      expect(document.querySelector('#video-stream-slot-cam1 video')).toBe(v1);
      act(() => { fireEvent.error(v1); });
      act(() => { fireEvent.error(tile1.querySelector('img')!); });
      expect(useDisplayStore.getState().video.mode).toBe('widgets');
      expect(useDisplayStore.getState().video.streams).toBeUndefined();
    });
  });

  describe('Lazy HUD error boundary and retry', () => {
    it('keeps video slots mounted when Hud chunk fails and retries on next activation', async () => {
      vi.useRealTimers();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      let shouldReject = true;
      vi.resetModules();
      vi.doMock('./Hud', async (importOriginal) => {
        if (shouldReject) throw new Error('HUD chunk fetch failed');
        return importOriginal();
      });
      try {
        const { VideoStage: IsolatedVideoStage } = await import('./VideoStage');
        const { useDisplayStore: isolatedStore } = await import('../store');
        const { container } = render(<IsolatedVideoStage />);

        act(() => {
          isolatedStore.setState({ video: { mode: 'video', primary: { id: 'cam1', stream_url: 'http://cam/1.mjpeg', type: 'mjpeg' }, pip: null } });
        });
        await vi.waitFor(() => { expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining('video-hud'), expect.any(Error)); });
        expect(container.querySelector('#video-primary-slot')).not.toBeNull();
        expect(container.querySelector('#video-hud-overlay')).toBeNull();

        shouldReject = false;
        act(() => { isolatedStore.setState({ video: { mode: 'widgets', primary: null, pip: null } }); });
        act(() => {
          isolatedStore.setState({ video: { mode: 'video', primary: { id: 'cam1', stream_url: 'http://cam/1.mjpeg', type: 'mjpeg' }, pip: null } });
        });
        await act(async () => { await import('./Hud'); await Promise.resolve(); });
        expect(container.querySelector('#video-hud-overlay')).not.toBeNull();
      } finally {
        vi.doUnmock('./Hud');
        vi.resetModules();
        consoleError.mockRestore();
        consoleWarn.mockRestore();
        vi.useFakeTimers();
      }
    });
  });
});
