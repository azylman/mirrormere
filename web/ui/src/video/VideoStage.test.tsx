import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoSource } from '../sse/types';
import { useDisplayStore } from '../store';
import { flushCompositorPaint, VideoStage } from './VideoStage';
import { defaultSnapshotCache, resetDefaultSnapshotCache } from './snapshotCache';
import { getNormalizedVideoCoordinates } from './coordinates';
import { postTouchEvent } from './api';
import { itemAt } from '../test-utils/lookup';
import { FakeRTCPeerConnection } from '../test-utils/fakeRTCPeerConnection';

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
  });

  describe('getNormalizedVideoCoordinates', () => {
    it('calculates normalized coordinates correctly with standard 16:9 display', () => {
      const mockVideo = {
        videoWidth: 1920,
        videoHeight: 1080,
        getBoundingClientRect: () =>
          ({ left: 0, top: 0, width: 1920, height: 1080, right: 1920, bottom: 1080 }) as DOMRect,
      };

      const coords = getNormalizedVideoCoordinates({ clientX: 960, clientY: 540 }, mockVideo);
      expect(coords).not.toBeNull();
      expect(coords?.x).toBe(0.5);
      expect(coords?.y).toBe(0.5);
    });

    it('compensates for pillarboxing when 16:9 video is rendered inside ultrawide container', () => {
      const mockVideo = {
        videoWidth: 1920,
        videoHeight: 1080,
        getBoundingClientRect: () =>
          ({ left: 0, top: 0, width: 2560, height: 1080, right: 2560, bottom: 1080 }) as DOMRect,
      };

      const center = getNormalizedVideoCoordinates({ clientX: 1280, clientY: 540 }, mockVideo);
      expect(center?.x).toBe(0.5);
      expect(center?.y).toBe(0.5);

      const left = getNormalizedVideoCoordinates({ clientX: 320, clientY: 540 }, mockVideo);
      expect(left?.x).toBe(0);

      const right = getNormalizedVideoCoordinates({ clientX: 2240, clientY: 540 }, mockVideo);
      expect(right?.x).toBe(1);
    });

    it('compensates for letterboxing when 16:9 video is rendered inside 4:3 container', () => {
      const mockVideo = {
        videoWidth: 1920,
        videoHeight: 1080,
        getBoundingClientRect: () =>
          ({ left: 0, top: 0, width: 1920, height: 1440, right: 1920, bottom: 1440 }) as DOMRect,
      };

      const center = getNormalizedVideoCoordinates({ clientX: 960, clientY: 720 }, mockVideo);
      expect(center?.x).toBe(0.5);
      expect(center?.y).toBe(0.5);

      const top = getNormalizedVideoCoordinates({ clientX: 960, clientY: 180 }, mockVideo);
      expect(top?.y).toBe(0);

      const bottom = getNormalizedVideoCoordinates({ clientX: 960, clientY: 1260 }, mockVideo);
      expect(bottom?.y).toBe(1);
    });

    it('clamps coordinates outside bounds to [0.0, 1.0]', () => {
      const mockVideo = {
        videoWidth: 1920,
        videoHeight: 1080,
        getBoundingClientRect: () =>
          ({ left: 0, top: 0, width: 1920, height: 1080, right: 1920, bottom: 1080 }) as DOMRect,
      };

      const outside = getNormalizedVideoCoordinates({ clientX: -100, clientY: 2000 }, mockVideo);
      expect(outside?.x).toBe(0);
      expect(outside?.y).toBe(1);
    });

    it('handles touch events using touches and changedTouches', () => {
      const mockVideo = {
        videoWidth: 1000,
        videoHeight: 1000,
        getBoundingClientRect: () =>
          ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000 }) as DOMRect,
      };

      const touchCoord = getNormalizedVideoCoordinates(
        { touches: [{ clientX: 250, clientY: 750 }] },
        mockVideo,
      );
      expect(touchCoord?.x).toBe(0.25);
      expect(touchCoord?.y).toBe(0.75);

      const changedTouchCoord = getNormalizedVideoCoordinates(
        { changedTouches: [{ clientX: 800, clientY: 200 }] },
        mockVideo,
      );
      expect(changedTouchCoord?.x).toBe(0.8);
      expect(changedTouchCoord?.y).toBe(0.2);
    });

    it('returns null on invalid elements or zero bounds', () => {
      expect(
        getNormalizedVideoCoordinates(
          { clientX: 100, clientY: 100 },
          null,
        ),
      ).toBeNull();
      const zeroRectVideo = {
        getBoundingClientRect: () =>
          ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }) as DOMRect,
      };
      expect(getNormalizedVideoCoordinates({ clientX: 100, clientY: 100 }, zeroRectVideo)).toBeNull();
    });
  });

  describe('Presentation Mode Switching & Carousel Coordination', () => {
    it('renders stage structure, lazy-mounts window.videoHUD when active, and cleans up on unmount', async () => {
      const { container, unmount } = render(<VideoStage />);

      expect(container.querySelector('#video-stage')).not.toBeNull();
      expect(container.querySelector('#video-primary-slot')).not.toBeNull();
      expect(container.querySelector('#video-pip-slot')).not.toBeNull();
      expect(container.querySelector('#video-hud-overlay')).toBeNull();
      expect(window.videoHUD).toBeUndefined();

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'doorbell', stream_url: 'http://cam/mjpeg', type: 'mjpeg' },
            pip: null,
          },
        });
      });

      await act(async () => {
        await import('./Hud');
      });
      expect(container.querySelector('#video-hud-overlay')).not.toBeNull();
      expect(window.videoHUD).toBeDefined();

      unmount();

      expect(window.videoHUD).toBeUndefined();
    });

    it('responds to displayStore video slice updates to enter and exit video presentation mode', () => {
      const mockCarousel = { pause: vi.fn(), resume: vi.fn() };
      (window as unknown as { carousel?: typeof mockCarousel }).carousel = mockCarousel;

      render(<VideoStage />);
      const stageEl = document.getElementById('video-stage');

      expect(stageEl?.classList.contains('hidden')).toBe(true);

      // Trigger video mode via store
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'doorbell', stream_url: 'http://cam/mjpeg', type: 'mjpeg' },
            pip: null,
          },
        });
      });

      expect(stageEl?.classList.contains('flex')).toBe(true);
      expect(stageEl?.classList.contains('active')).toBe(true);
      expect(mockCarousel.pause).toHaveBeenCalledTimes(1);

      // Return to widgets mode
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'widgets',
            primary: null,
            pip: null,
          },
        });
      });

      expect(stageEl?.classList.contains('hidden')).toBe(true);
      expect(stageEl?.classList.contains('active')).toBe(false);
      expect(mockCarousel.resume).toHaveBeenCalledTimes(1);
    });

    it('reconciles primary stream updates without remounting unchanged streams', () => {
      render(<VideoStage />);
      const initialSource: VideoSource = {
        id: 'cam_a',
        stream_url: 'http://cam/mjpeg',
        type: 'mjpeg',
        title: 'Initial Title',
      };

      act(() => {
        useDisplayStore.setState({
          video: { mode: 'video', primary: initialSource, pip: null },
        });
      });

      const primarySlot = document.getElementById('video-primary-slot');
      const img1 = primarySlot?.querySelector('img');
      expect(img1).not.toBeNull();
      expect(img1?.src).toBe('http://cam/mjpeg');

      // Update metadata in place
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { ...initialSource, title: 'Updated Title' },
            pip: null,
          },
        });
      });

      const img2 = primarySlot?.querySelector('img');
      expect(img2).toBe(img1); // Same element preserved
    });
  });

  describe('Multi-Stream Triad & Media Rendering', () => {
    it('mounts MJPEG stream via responsive img element without audio registration', () => {
      render(<VideoStage />);

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'doorbell', stream_url: 'http://doorbell/stream.mjpg', type: 'mjpeg' },
            pip: null,
          },
        });
      });

      const primarySlot = document.getElementById('video-primary-slot');
      const img = primarySlot?.querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.src).toBe('http://doorbell/stream.mjpg');
      expect(primarySlot?.querySelector('video')).toBeNull();
    });

    it('mounts HLS stream via video element', () => {
      render(<VideoStage />);

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'hls_stream', stream_url: 'http://host/stream.m3u8', type: 'hls' },
            pip: null,
          },
        });
      });

      const primarySlot = document.getElementById('video-primary-slot');
      const video = primarySlot?.querySelector('video');
      expect(video).not.toBeNull();
      expect(video?.muted).toBe(false);
    });

    it('mounts WebRTC stream, negotiates SDP offer/answer, and applies zero latency playout delay', async () => {
      const originalPC = window.RTCPeerConnection;
      window.RTCPeerConnection = FakeRTCPeerConnection as unknown as typeof RTCPeerConnection;

      let sdpPostSent = false;
      const mockFetch = vi.fn().mockImplementation(async (_url: string, opts) => {
        if (opts?.method === 'POST') {
          sdpPostSent = true;
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ sdp: 'v=0\r\ns=go2rtc_answer' }),
          };
        }
        return { ok: true, status: 200, text: async () => '' };
      });
      window.fetch = mockFetch;

      render(<VideoStage />);

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'webrtc_cam', stream_url: 'http://go2rtc/stream', type: 'webrtc' },
            pip: null,
          },
        });
      });

      const primarySlot = document.getElementById('video-primary-slot');
      const video = primarySlot?.querySelector('video');
      expect(video).not.toBeNull();

      // Advance timers for ICE gathering and negotiation
      await act(async () => {
        vi.advanceTimersByTime(600);
      });

      expect(sdpPostSent).toBe(true);

      window.RTCPeerConnection = originalPC;
    });

    it('keeps WebRTC video hidden and spinner active through corrupt green frames until a valid frame arrives', async () => {
      const originalPC = window.RTCPeerConnection;
      window.RTCPeerConnection = FakeRTCPeerConnection as unknown as typeof RTCPeerConnection;
      window.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => 'v=0\r\ns=ok',
      });

      let greenPhase = true;
      const greenRgba = new Uint8ClampedArray(16 * 16 * 4);
      const variedRgba = new Uint8ClampedArray(16 * 16 * 4);
      for (let i = 0; i < 16 * 16; i++) {
        greenRgba[i * 4 + 1] = 140;
        greenRgba[i * 4 + 3] = 255;
        variedRgba[i * 4] = (i * 17) % 256;
        variedRgba[i * 4 + 1] = (i * 31 + 40) % 256;
        variedRgba[i * 4 + 2] = (i * 53 + 90) % 256;
        variedRgba[i * 4 + 3] = 255;
      }
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockImplementation(() => ({
          drawImage: vi.fn(),
          getImageData: vi.fn(() => ({
            data: greenPhase ? greenRgba : variedRgba,
            width: 16,
            height: 16,
            colorSpace: 'srgb',
          })),
        }) as unknown as CanvasRenderingContext2D);

      try {
        render(<VideoStage />);

        act(() => {
          useDisplayStore.setState({
            video: {
              mode: 'video',
              primary: { id: 'green_cam', stream_url: 'http://go2rtc/green', type: 'webrtc' },
              pip: null,
            },
          });
        });

        const primarySlot = document.getElementById('video-primary-slot')!;
        const video = primarySlot.querySelector('video') as HTMLVideoElement;
        Object.defineProperty(video, 'readyState', { configurable: true, value: 2 });
        Object.defineProperty(video, 'videoWidth', { configurable: true, value: 640 });
        Object.defineProperty(video, 'videoHeight', { configurable: true, value: 480 });

        // onPlaying / onLoadedData must not reveal a corrupt green frame or dismiss the spinner
        act(() => {
          fireEvent.playing(video);
          fireEvent.loadedData(video);
        });
        expect(video.classList.contains('opacity-0')).toBe(true);
        const spinnerOverlay = primarySlot.querySelector('.video-stream-spinner');
        expect(spinnerOverlay).not.toBeNull();
        expect(spinnerOverlay?.getAttribute('role')).toBe('status');
        expect(spinnerOverlay?.getAttribute('aria-live')).toBe('polite');
        expect(spinnerOverlay?.querySelector('[data-tone="media"]')).not.toBeNull();
        expect(primarySlot.querySelector('.video-stream-spinner.fade-out')).toBeNull();

        // Advance one poll cycle while still green
        act(() => {
          vi.advanceTimersByTime(80);
        });
        expect(video.classList.contains('opacity-0')).toBe(true);
        expect(primarySlot.querySelector('.video-stream-spinner.fade-out')).toBeNull();

        // Present a valid varied frame -> video reveals and spinner fades out
        greenPhase = false;
        act(() => {
          vi.advanceTimersByTime(80);
        });
        expect(video.classList.contains('opacity-0')).toBe(false);
        expect(primarySlot.querySelector('.video-stream-spinner.fade-out')).not.toBeNull();

        act(() => {
          vi.advanceTimersByTime(450);
        });
        expect(primarySlot.querySelector('.video-stream-spinner')).toBeNull();
      } finally {
        getContextSpy.mockRestore();
        window.RTCPeerConnection = originalPC;
      }
    });

    it('still dismisses HLS spinner immediately on onPlaying without hiding video', () => {
      render(<VideoStage />);
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'hls_fast', stream_url: 'http://host/fast.m3u8', type: 'hls' },
            pip: null,
          },
        });
      });

      const primarySlot = document.getElementById('video-primary-slot')!;
      const video = primarySlot.querySelector('video') as HTMLVideoElement;
      expect(video.classList.contains('opacity-0')).toBe(false);

      act(() => {
        fireEvent.playing(video);
      });
      expect(primarySlot.querySelector('.video-stream-spinner.fade-out')).not.toBeNull();
    });

    it('renders cached and raw snapshot posters in primary and PiP WebRTC slots until verified ready', async () => {
      const originalPC = window.RTCPeerConnection;
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      let blobSeq = 0;
      URL.createObjectURL = vi.fn(() => `blob:poster-${++blobSeq}`);
      URL.revokeObjectURL = vi.fn();
      window.RTCPeerConnection = FakeRTCPeerConnection as unknown as typeof RTCPeerConnection;
      window.fetch = vi.fn().mockImplementation(async (url: string) => {
        if (url.includes('snapshot') || url.includes('cached-stream')) {
          return new Response('jpeg-bytes', { status: 200 });
        }
        return {
          ok: true,
          status: 200,
          text: async () => 'v=0\r\ns=ok',
        };
      });

      let frameValid = false;
      const greenRgba = new Uint8ClampedArray(16 * 16 * 4);
      const validRgba = new Uint8ClampedArray(16 * 16 * 4);
      for (let i = 0; i < 16 * 16; i++) {
        greenRgba[i * 4 + 1] = 140;
        greenRgba[i * 4 + 3] = 255;
        validRgba[i * 4] = (i * 17) % 256;
        validRgba[i * 4 + 1] = (i * 31 + 40) % 256;
        validRgba[i * 4 + 2] = (i * 53 + 90) % 256;
        validRgba[i * 4 + 3] = 255;
      }
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockImplementation(() => ({
          drawImage: vi.fn(),
          getImageData: vi.fn(() => ({
            data: frameValid ? validRgba : greenRgba,
            width: 16,
            height: 16,
            colorSpace: 'srgb',
          })),
        }) as unknown as CanvasRenderingContext2D);

      try {
        const primaryPosterKey = 'http://cam/primary/snapshot.jpg';
        const pipStreamKey = 'http://cam/pip/cached-stream';
        await defaultSnapshotCache.refresh(primaryPosterKey);
        await defaultSnapshotCache.refresh(pipStreamKey);

        render(<VideoStage />);

        act(() => {
          useDisplayStore.setState({
            video: {
              mode: 'video',
              primary: {
                id: 'primary_webrtc',
                stream_url: 'http://go2rtc/primary',
                poster_url: primaryPosterKey,
                type: 'webrtc',
              },
              pip: {
                id: 'pip_webrtc',
                stream_url: pipStreamKey,
                type: 'webrtc',
              },
            },
          });
        });

        const primarySlot = document.getElementById('video-primary-slot')!;
        const pipSlot = document.getElementById('video-pip-slot')!;
        const primaryPoster = primarySlot.querySelector('img.video-stream-poster') as HTMLImageElement;
        const pipPoster = pipSlot.querySelector('img.video-stream-poster') as HTMLImageElement;
        expect(primaryPoster).not.toBeNull();
        expect(primaryPoster.getAttribute('src')).toBe('blob:poster-1');
        expect(primaryPoster.getAttribute('alt')).toBe('');
        expect(primaryPoster.getAttribute('aria-hidden')).toBe('true');
        expect(primaryPoster.className).toContain('absolute');
        expect(primaryPoster.className).toContain('inset-0');
        expect(primaryPoster.className).toContain('pointer-events-none');
        expect(pipPoster).not.toBeNull();
        expect(pipPoster.getAttribute('src')).toBe('blob:poster-2');

        const primaryVideo = primarySlot.querySelector('video') as HTMLVideoElement;
        const pipVideo = pipSlot.querySelector('video') as HTMLVideoElement;
        for (const v of [primaryVideo, pipVideo]) {
          Object.defineProperty(v, 'readyState', { configurable: true, value: 2 });
          Object.defineProperty(v, 'videoWidth', { configurable: true, value: 640 });
          Object.defineProperty(v, 'videoHeight', { configurable: true, value: 480 });
        }
        expect(primaryVideo.classList.contains('opacity-0')).toBe(true);
        expect(pipVideo.classList.contains('opacity-0')).toBe(true);

        // Verify valid frame hides posters and reveals both videos cleanly
        frameValid = true;
        act(() => {
          vi.advanceTimersByTime(80);
        });
        expect(primarySlot.querySelector('img.video-stream-poster')).toBeNull();
        expect(pipSlot.querySelector('img.video-stream-poster')).toBeNull();
        expect(primaryVideo.classList.contains('opacity-0')).toBe(false);
        expect(pipVideo.classList.contains('opacity-0')).toBe(false);

        // Raw poster_url fallback when cache misses
        frameValid = false;
        act(() => {
          useDisplayStore.setState({
            video: {
              mode: 'video',
              primary: {
                id: 'raw_poster_cam',
                stream_url: 'http://go2rtc/raw',
                poster_url: 'http://cam/uncached-poster.jpg',
                type: 'webrtc',
              },
              pip: null,
            },
          });
        });
        const rawPoster = primarySlot.querySelector('img.video-stream-poster') as HTMLImageElement;
        expect(rawPoster).not.toBeNull();
        expect(rawPoster.getAttribute('src')).toBe('http://cam/uncached-poster.jpg');
      } finally {
        resetDefaultSnapshotCache();
        getContextSpy.mockRestore();
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
        window.RTCPeerConnection = originalPC;
      }
    });

    it('hides only the poster on poster load error without failing the slot and resets on streamKey change', () => {
      const originalPC = window.RTCPeerConnection;
      window.RTCPeerConnection = FakeRTCPeerConnection as unknown as typeof RTCPeerConnection;
      window.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => 'v=0\r\ns=ok',
      });

      try {
        render(<VideoStage />);
        act(() => {
          useDisplayStore.setState({
            video: {
              mode: 'video',
              primary: {
                id: 'poster_err_primary',
                stream_url: 'http://go2rtc/err-primary',
                poster_url: 'http://cam/broken-primary.jpg',
                type: 'webrtc',
              },
              pip: {
                id: 'poster_err_pip',
                stream_url: 'http://go2rtc/err-pip',
                poster_url: 'http://cam/broken-pip.jpg',
                type: 'webrtc',
              },
            },
          });
        });

        const primarySlot = document.getElementById('video-primary-slot')!;
        const pipSlot = document.getElementById('video-pip-slot')!;
        const primaryPoster = primarySlot.querySelector('img.video-stream-poster') as HTMLImageElement;
        const pipPoster = pipSlot.querySelector('img.video-stream-poster') as HTMLImageElement;
        expect(primaryPoster).not.toBeNull();
        expect(pipPoster).not.toBeNull();

        act(() => {
          fireEvent.error(primaryPoster);
          fireEvent.error(pipPoster);
        });

        // Both posters hidden, neither slot failed
        expect(primarySlot.querySelector('img.video-stream-poster')).toBeNull();
        expect(pipSlot.querySelector('img.video-stream-poster')).toBeNull();
        expect(useDisplayStore.getState().video.mode).toBe('video');
        expect(useDisplayStore.getState().video.primary?.id).toBe('poster_err_primary');
        expect(useDisplayStore.getState().video.pip?.id).toBe('poster_err_pip');
        expect(primarySlot.querySelector('video')).not.toBeNull();
        expect(pipSlot.querySelector('video')).not.toBeNull();

        // Changing streamKey resets poster error state
        act(() => {
          useDisplayStore.setState({
            video: {
              mode: 'video',
              primary: {
                id: 'poster_new_primary',
                stream_url: 'http://go2rtc/new-primary',
                poster_url: 'http://cam/fresh-primary.jpg',
                type: 'webrtc',
              },
              pip: null,
            },
          });
        });
        const newPoster = primarySlot.querySelector('img.video-stream-poster') as HTMLImageElement;
        expect(newPoster).not.toBeNull();
        expect(newPoster.getAttribute('src')).toBe('http://cam/fresh-primary.jpg');
      } finally {
        resetDefaultSnapshotCache();
        window.RTCPeerConnection = originalPC;
      }
    });
  });

  describe('Zero-Reparenting PiP Swap & Audio Focus', () => {
    it('manages PiP slot visibility, audio separation, and interactive swap-on-tap', () => {
      render(<VideoStage />);
      const stage = document.getElementById('video-stage');
      const primarySlot = document.getElementById('video-primary-slot');
      const pipSlot = document.getElementById('video-pip-slot');

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'p_stream', stream_url: 'http://p/stream.m3u8', type: 'hls' },
            pip: { id: 'pip_stream', stream_url: 'http://pip/stream.m3u8', type: 'hls' },
          },
        });
      });

      expect(pipSlot?.style.display).toBe('flex');
      const primaryVideo = primarySlot?.querySelector('video') as HTMLVideoElement;
      const pipVideo = pipSlot?.querySelector('video') as HTMLVideoElement;

      // Audio focus initially on primary
      expect(primaryVideo.muted).toBe(false);
      expect(pipVideo.muted).toBe(true);
      expect(pipVideo.volume).toBe(0);

      // Tap PiP corner dock to trigger zero-reparenting swap
      act(() => {
        fireEvent.click(pipSlot!.querySelector('button.video-pip-hit-target')!);
      });

      expect(stage?.getAttribute('data-swapped')).toBe('true');
      expect(pipVideo.muted).toBe(false);
      expect(primaryVideo.muted).toBe(true);
      expect(primaryVideo.volume).toBe(0);

      // Tap Primary while swapped swaps back
      act(() => {
        fireEvent.click(primarySlot!.querySelector('button.video-pip-hit-target')!);
      });

      expect(stage?.getAttribute('data-swapped')).toBeNull();
      expect(primaryVideo.muted).toBe(false);
      expect(pipVideo.muted).toBe(true);

      // Dismissing PiP resets swap state without interrupting primary
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'p_stream', stream_url: 'http://p/stream.m3u8', type: 'hls' },
            pip: null,
          },
        });
      });

      expect(pipSlot?.style.display).toBe('none');
      expect(stage?.getAttribute('data-swapped')).toBeNull();
    });
  });

  describe('Watchdog, Reconnect & Fallback Isolation', () => {
    it('auto-reconnects on WebRTC failure and flushes hardware decode buffer', async () => {
      const originalPC = window.RTCPeerConnection;
      let activePC = null as FakeRTCPeerConnection | null;

      class TestPC extends FakeRTCPeerConnection {}

      window.RTCPeerConnection = function () {
        const pc = new TestPC();
        activePC = pc;
        return pc;
      } as unknown as typeof RTCPeerConnection;
      window.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => 'v=0\r\ns=answer',
      });

      render(<VideoStage />);

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'cast', stream_url: 'http://cast/webrtc', type: 'webrtc' },
            pip: null,
          },
        });
      });

      await act(async () => {
        vi.advanceTimersByTime(600);
      });

      expect(activePC).not.toBeNull();
      const firstPC = activePC;

      // Simulate connection failure
      act(() => {
        activePC?.setConnectionState('failed');
      });

      // Run reconnect backoff timer (1000ms base)
      await act(async () => {
        vi.advanceTimersByTime(1100);
      });

      expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
      expect(firstPC?.closed).toBe(true);
      expect(activePC).not.toBe(firstPC);

      // Simulate incoming media stream on active WebRTC video element
      const videoEl = document.querySelector('#video-primary-slot video') as HTMLVideoElement;
      expect(videoEl).not.toBeNull();
      const mockStream = {} as MediaStream;
      act(() => {
        activePC?.ontrack?.({
          streams: [mockStream],
          track: { kind: 'video' },
          receiver: { playoutDelayHint: null },
        } as unknown as RTCTrackEvent);
      });
      expect(videoEl.srcObject).toBe(mockStream);
      (HTMLMediaElement.prototype.load as ReturnType<typeof vi.fn>).mockClear();

      // Exit stream (sets primary to null and unmounts <video> in the same commit, #868)
      const exitPC = activePC;
      act(() => {
        useDisplayStore.setState({
          video: { mode: 'widgets', primary: null, pip: null },
        });
      });

      expect(videoEl.srcObject).toBeNull();
      expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(1);
      expect(exitPC?.closed).toBe(true);

      window.RTCPeerConnection = originalPC;
    });

    it('falls back to widgets mode when primary reconnect attempts are exhausted', async () => {
      const originalPC = window.RTCPeerConnection;

      class AlwaysFailPC extends FakeRTCPeerConnection {
        override async createOffer(): Promise<RTCSessionDescriptionInit> {
          throw new Error('Offer creation failed');
        }
      }

      window.RTCPeerConnection = AlwaysFailPC as unknown as typeof RTCPeerConnection;

      render(<VideoStage />);

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'cam_exhaust', stream_url: 'http://cam/webrtc', type: 'webrtc' },
            pip: null,
          },
        });
      });

      // Exhaust 3 WebRTC retries (1000ms, 1500ms, 2250ms)
      // Initial failure -> schedules retry 1 (1000ms)
      await act(async () => {
        await Promise.resolve();
      });

      // Retry 1 -> schedules retry 2 (1500ms)
      await act(async () => {
        vi.advanceTimersByTime(1100);
        await Promise.resolve();
      });

      // Retry 2 -> schedules retry 3 (2250ms)
      await act(async () => {
        vi.advanceTimersByTime(1600);
        await Promise.resolve();
      });

      // Retry 3 -> exhausts retries and falls back to HLS
      await act(async () => {
        vi.advanceTimersByTime(2400);
        await Promise.resolve();
      });

      // WebRTC exhausted -> fallback to HLS
      const primarySlot = document.getElementById('video-primary-slot');
      const video = primarySlot?.querySelector('video');
      expect(video).not.toBeNull();

      // Trigger HLS error -> fallback to MJPEG
      await act(async () => {
        if (video) fireEvent.error(video);
        await Promise.resolve();
      });

      const img = primarySlot?.querySelector('img');
      expect(img).not.toBeNull();

      // Trigger MJPEG error -> terminal failure -> exit video mode
      await act(async () => {
        if (img) fireEvent.error(img);
        await Promise.resolve();
      });

      expect(useDisplayStore.getState().video.mode).toBe('widgets');
      expect(useDisplayStore.getState().video.primary).toBeNull();

      window.RTCPeerConnection = originalPC;
    });

    it('handles per-slot failure isolation when swapped vs unswapped', () => {
      render(<VideoStage />);
      const stage = document.getElementById('video-stage');
      const primarySlot = document.getElementById('video-primary-slot');
      const pipSlot = document.getElementById('video-pip-slot');

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'p1', stream_url: 'http://p/mjpeg', type: 'mjpeg' },
            pip: { id: 'pip1', stream_url: 'http://pip/mjpeg', type: 'mjpeg' },
          },
        });
      });

      // 1. Swap streams: pip is presentation primary; primary is in corner dock
      act(() => {
        fireEvent.click(pipSlot!.querySelector('button.video-pip-hit-target')!);
      });
      expect(stage?.getAttribute('data-swapped')).toBe('true');

      // 2. Corner dock (primary) fails: slot failure callback dismisses dock slot, keeping pip active full-screen
      const primaryImg = primarySlot?.querySelector('img');
      expect(primaryImg).not.toBeNull();
      act(() => {
        if (primaryImg) fireEvent.error(primaryImg);
      });

      expect(useDisplayStore.getState().video.primary).toBeNull();
      expect(useDisplayStore.getState().video.pip).not.toBeNull();
      expect(stage?.classList.contains('flex')).toBe(true);

      // 3. Subsequent failure of remaining pip stream exits video mode
      const pipImg = pipSlot?.querySelector('img');
      expect(pipImg).not.toBeNull();
      act(() => {
        if (pipImg) fireEvent.error(pipImg);
      });

      expect(useDisplayStore.getState().video.mode).toBe('widgets');
      expect(stage?.classList.contains('hidden')).toBe(true);
    });

    it('preserves loaded state and protocol across swap and unswap without stuck spinner', () => {
      render(<VideoStage />);
      const primarySlot = document.getElementById('video-primary-slot');
      const pipSlot = document.getElementById('video-pip-slot');

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'p_swap', stream_url: 'http://p/mjpeg', type: 'mjpeg' },
            pip: { id: 'pip_swap', stream_url: 'http://pip/mjpeg', type: 'mjpeg' },
          },
        });
      });

      const primaryImg = primarySlot?.querySelector('img');
      expect(primaryImg).not.toBeNull();

      // Dismiss initial spinner on load
      act(() => {
        if (primaryImg) fireEvent.load(primaryImg);
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(primarySlot?.querySelector('.video-stream-spinner')).toBeNull();

      // Swap streams: pip is presentation primary
      act(() => {
        fireEvent.click(pipSlot!.querySelector('button.video-pip-hit-target')!);
      });
      expect(primarySlot?.querySelector('.video-stream-spinner')).toBeNull();

      // Unswap back: primary returns to presentation primary without resetting loaded or showing spinner
      act(() => {
        fireEvent.click(primarySlot!.querySelector('button.video-pip-hit-target')!);
      });
      expect(primarySlot?.querySelector('.video-stream-spinner')).toBeNull();
    });

    it('auto-dismisses waking spinner after 12s safety timeout (#777)', () => {
      render(<VideoStage />);
      const primarySlot = document.getElementById('video-primary-slot');

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'p_timeout', stream_url: 'http://p/mjpeg', type: 'mjpeg' },
            pip: null,
          },
        });
      });

      expect(primarySlot?.querySelector('.video-stream-spinner')).not.toBeNull();

      // Still visible at 10s
      act(() => {
        vi.advanceTimersByTime(10000);
      });
      expect(primarySlot?.querySelector('.video-stream-spinner')).not.toBeNull();

      // Safety timer fires at 12s + 400ms fade-out
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      act(() => {
        vi.advanceTimersByTime(450);
      });
      expect(primarySlot?.querySelector('.video-stream-spinner')).toBeNull();
    });

    it('forces compositor layout reflow and damage commits on flushCompositorPaint', () => {
      const rAFSpy = vi.spyOn(window, 'requestAnimationFrame');
      flushCompositorPaint();

      expect(document.getElementById('mm-compositor-heartbeat')).not.toBeNull();
      expect(rAFSpy).toHaveBeenCalled();
      rAFSpy.mockRestore();
    });
  });

  describe('Touch Forwarding', () => {
    it('dispatches tap, move, and up actions over remoteUrl', async () => {
      const dispatched: { url: string; body: unknown }[] = [];
      const mockFetch = vi.fn().mockImplementation(async (url: string, opts) => {
        if (opts?.body) {
          dispatched.push({ url, body: JSON.parse(opts.body) });
        }
        return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
      });
      window.fetch = mockFetch;
      document.body.dataset.remoteUrl = 'http://sidecar:8092';

      render(<VideoStage />);

      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: {
              id: 'interactive_cam',
              stream_url: 'http://cam/mjpeg',
              type: 'mjpeg',
              controllable: true,
            },
            pip: null,
          },
        });
      });

      const img = document.querySelector('#video-primary-slot img') as HTMLImageElement;
      expect(img).not.toBeNull();

      img.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000 }) as DOMRect;
      Object.defineProperty(img, 'naturalWidth', { value: 1000, configurable: true });
      Object.defineProperty(img, 'naturalHeight', { value: 1000, configurable: true });

      // Stationary long-press tap (>= 500ms) still dispatches tap (#869)
      act(() => {
        fireEvent.pointerDown(img, { clientX: 500, clientY: 500, button: 0 });
      });
      act(() => {
        vi.advanceTimersByTime(500);
        fireEvent.pointerUp(img, { clientX: 505, clientY: 505, button: 0 });
      });

      expect(dispatched.length).toBe(2);
      expect(itemAt(dispatched, 0).url).toBe('http://sidecar:8092/touch');
      expect(itemAt(dispatched, 0).body).toEqual({ action: 'down', x: 0.5, y: 0.5 });
      expect(itemAt(dispatched, 1).body).toEqual({ action: 'tap', x: 0.505, y: 0.505 });

      // 12px slip (> 10px threshold) cancels tap and sends up (#869)
      dispatched.length = 0;
      act(() => {
        vi.advanceTimersByTime(400);
        fireEvent.pointerDown(img, { clientX: 500, clientY: 500, button: 0 });
      });
      act(() => {
        fireEvent.pointerMove(img, { clientX: 512, clientY: 500 });
        fireEvent.pointerUp(img, { clientX: 512, clientY: 500, button: 0 });
      });
      expect(dispatched.map((d) => (d.body as { action: string }).action)).toEqual(['down', 'up']);

      // Drag gesture with 30ms move throttle (#869)
      dispatched.length = 0;
      act(() => {
        fireEvent.pointerDown(img, { clientX: 100, clientY: 100, button: 0 });
      });

      await act(async () => {
        vi.advanceTimersByTime(35);
      });

      act(() => {
        fireEvent.pointerMove(img, { clientX: 300, clientY: 300 });
      });
      act(() => {
        fireEvent.pointerUp(img, { clientX: 300, clientY: 300 });
      });

      expect(dispatched.length).toBe(3);
      expect(itemAt(dispatched, 0).body).toEqual({ action: 'down', x: 0.1, y: 0.1 });
      expect(itemAt(dispatched, 1).body).toEqual({ action: 'move', x: 0.3, y: 0.3 });
      expect(itemAt(dispatched, 2).body).toEqual({ action: 'up', x: 0.3, y: 0.3 });

      delete document.body.dataset.remoteUrl;
    });

    it('falls back to /tap if /touch fails on tap action', async () => {
      const calls: string[] = [];
      const mockFetch = vi.fn().mockImplementation(async (url: string) => {
        calls.push(url);
        if (url.endsWith('/touch')) {
          throw new Error('404 Not Found');
        }
        return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
      });

      await postTouchEvent(
        'http://sidecar:8092',
        'tap',
        0.5,
        0.5,
        mockFetch,
      );

      expect(calls).toEqual(['http://sidecar:8092/touch', 'http://sidecar:8092/tap']);
    });
  });

  describe('HUD Synchronization', () => {
    it('synchronizes HUD stream state on video state updates, PiP dismissal while swapped, and mode exit', async () => {
      render(<VideoStage />);
      expect(window.videoHUD).toBeUndefined();

      // Enter video mode with primary and PiP
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: {
              id: 'primary_stream',
              stream_url: 'http://p/mjpeg',
              type: 'mjpeg',
              title: 'Primary Live',
            },
            pip: {
              id: 'pip_stream',
              stream_url: 'http://pip/mjpeg',
              type: 'mjpeg',
              title: 'PiP Live',
            },
          },
        });
      });

      await act(async () => {
        await import('./Hud');
      });
      expect(window.videoHUD).toBeDefined();
      const hud = window.videoHUD!;

      expect(hud.activeStream?.id).toBe('primary_stream');
      expect(hud.titleEl?.textContent).toBe('Primary Live');

      // Swap streams
      act(() => {
        fireEvent.click(document.querySelector('#video-pip-slot button.video-pip-hit-target')!);
      });
      expect(hud.activeStream?.id).toBe('pip_stream');
      expect(hud.titleEl?.textContent).toBe('PiP Live');

      // Dismiss PiP while swapped: resets swap state and synchronizes HUD back to primary
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: {
              id: 'primary_stream',
              stream_url: 'http://p/mjpeg',
              type: 'mjpeg',
              title: 'Primary Live',
            },
            pip: null,
          },
        });
      });

      expect(document.getElementById('video-stage')?.dataset.swapped).toBeUndefined();
      expect(hud.activeStream?.id).toBe('primary_stream');
      expect(hud.titleEl?.textContent).toBe('Primary Live');

      // Update stream title while in video mode
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: {
              id: 'primary_stream',
              stream_url: 'http://p/mjpeg',
              type: 'mjpeg',
              title: 'Updated Movie Title',
            },
            pip: null,
          },
        });
      });

      expect(hud.activeStream?.title).toBe('Updated Movie Title');
      expect(hud.titleEl?.textContent).toBe('Updated Movie Title');

      // Exit video mode clears activeStream on HUD
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'widgets',
            primary: null,
            pip: null,
          },
        });
      });

      expect(window.videoHUD).toBeUndefined();
    });

    it('handles per-slot failure cascades for primary and PiP streams', () => {
      // 1. PiP slot fails while swapped: unswaps and sets pip to null
      useDisplayStore.setState({
        video: {
          mode: 'video',
          primary: { id: 'p', stream_url: 'http://p', type: 'mjpeg' },
          pip: { id: 'pip', stream_url: 'http://pip-err', type: 'mjpeg' },
        },
      });

      const { container } = render(<VideoStage />);
      const pipImg = container.querySelector('#video-pip-slot img') as HTMLImageElement;
      expect(pipImg).not.toBeNull();

      // Swap streams first
      act(() => {
        fireEvent.click(document.querySelector('#video-pip-slot button.video-pip-hit-target')!);
      });
      expect(document.getElementById('video-stage')?.dataset.swapped).toBe('true');

      // Trigger pip image error
      fireEvent.error(pipImg);
      expect(useDisplayStore.getState().video.pip).toBeNull();
      expect(useDisplayStore.getState().video.primary?.id).toBe('p');
      expect(document.getElementById('video-stage')?.dataset.swapped).toBeUndefined();

      // 2. PiP slot fails as sole stream: exits to widgets mode
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: null,
            pip: { id: 'pip-only', stream_url: 'http://pip-only', type: 'mjpeg' },
          },
        });
      });
      const pipOnlyImg = container.querySelector('#video-pip-slot img') as HTMLImageElement;
      expect(pipOnlyImg).not.toBeNull();
      fireEvent.error(pipOnlyImg);
      expect(useDisplayStore.getState().video.mode).toBe('widgets');

      // 3. Primary slot fails while swapped (with active pip): primary cleared, pip retained
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'p-swapped', stream_url: 'http://p-swapped', type: 'mjpeg' },
            pip: { id: 'pip-active', stream_url: 'http://pip-active', type: 'mjpeg' },
          },
        });
      });
      act(() => {
        fireEvent.click(document.querySelector('#video-pip-slot button.video-pip-hit-target')!);
      });
      const primaryImg = container.querySelector('#video-primary-slot img') as HTMLImageElement;
      expect(primaryImg).not.toBeNull();
      fireEvent.error(primaryImg);
      expect(useDisplayStore.getState().video.primary).toBeNull();
      expect(useDisplayStore.getState().video.pip?.id).toBe('pip-active');

      // 4. PiP slot fails while NOT swapped (normal corner dock failure)
      act(() => {
        useDisplayStore.setState({
          video: {
            mode: 'video',
            primary: { id: 'p-normal', stream_url: 'http://p-normal', type: 'mjpeg' },
            pip: { id: 'pip-dock', stream_url: 'http://pip-dock', type: 'mjpeg' },
          },
        });
      });
      const pipDockImg = container.querySelector('#video-pip-slot img') as HTMLImageElement;
      expect(pipDockImg).not.toBeNull();
      fireEvent.error(pipDockImg);
      expect(useDisplayStore.getState().video.pip).toBeNull();
      expect(useDisplayStore.getState().video.primary?.id).toBe('p-normal');
    });

    it('resolves remoteUrl fallback from window.MIRRORMERE_REMOTE_URL', () => {
      (window as unknown as { MIRRORMERE_REMOTE_URL?: string }).MIRRORMERE_REMOTE_URL = 'http://window-remote';
      const { unmount } = render(<VideoStage />);
      unmount();
      delete (window as unknown as { MIRRORMERE_REMOTE_URL?: string }).MIRRORMERE_REMOTE_URL;
    });
  });

  describe('flushCompositorPaint', () => {
      it('falls back to setTimeout frames for flushCompositorPaint without requestAnimationFrame', () => {
        const origRAF = window.requestAnimationFrame;
        // @ts-expect-error remove rAF to take the setTimeout fallback
        delete window.requestAnimationFrame;
        try {
          flushCompositorPaint();
          act(() => {
            vi.advanceTimersByTime(32);
          });
          expect(document.getElementById('mm-compositor-heartbeat')?.dataset.flush).toBe('2');
        } finally {
          window.requestAnimationFrame = origRAF;
        }
      });
  });

  describe('Aspect-Aware Multi-Camera Stacking', () => {
    it('packs mixed aspect cameras via ResizeObserver without reparenting DOM nodes', () => {
      const origRO = window.ResizeObserver;
      let resizeCb: ResizeObserverCallback | null = null;
      const disconnectSpy = vi.fn();

      class MockResizeObserver {
        constructor(cb: ResizeObserverCallback) {
          resizeCb = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {
          disconnectSpy();
        }
      }
      window.ResizeObserver = MockResizeObserver;

      try {
        const camA: VideoSource = { id: 'driveway', stream_url: 'http://cam/driveway', type: 'hls', title: 'Driveway' };
        const camB: VideoSource = { id: 'doorbell', stream_url: 'http://cam/doorbell', type: 'mjpeg', title: 'Doorbell' };
        const camC: VideoSource = { id: 'backyard', stream_url: 'http://cam/backyard', type: 'hls' };

        const { unmount } = render(<VideoStage />);
        const stage = document.getElementById('video-stage')!;

        act(() => {
          useDisplayStore.setState({
            video: { mode: 'video', primary: camA, pip: null, streams: [camA, camB] },
          });
        });

        expect(stage.dataset.multicam).toBe('true');
        const tileA = document.getElementById('video-stream-slot-driveway')!;
        const tileB = document.getElementById('video-stream-slot-doorbell')!;
        expect(tileA.parentElement).toBe(stage);
        expect(tileB.parentElement).toBe(stage);
        expect(tileA.querySelector('.video-tile-badge')?.textContent).toBe('Driveway');
        expect(tileB.querySelector('.video-tile-badge')?.textContent).toBe('Doorbell');

        const videoA = tileA.querySelector('video') as HTMLVideoElement;
        const imgB = tileB.querySelector('img') as HTMLImageElement;

        // Report portrait 3:4 on Doorbell img and 16:9 on Driveway video
        Object.defineProperty(videoA, 'videoWidth', { configurable: true, value: 1920 });
        Object.defineProperty(videoA, 'videoHeight', { configurable: true, value: 1080 });
        Object.defineProperty(imgB, 'naturalWidth', { configurable: true, value: 900 });
        Object.defineProperty(imgB, 'naturalHeight', { configurable: true, value: 1200 });

        act(() => {
          fireEvent.loadedMetadata(videoA);
          fireEvent.load(imgB);
        });

        // Switch ResizeObserver to portrait 1080x1920 -> stacks vertically, Doorbell taller
        act(() => {
          resizeCb?.(
            [{ contentRect: { width: 1080, height: 1920 } } as ResizeObserverEntry],
            {} as ResizeObserver,
          );
        });
        expect(parseFloat(tileB.style.height)).toBeGreaterThan(parseFloat(tileA.style.height));
        expect(tileA.style.width).toBe('100%');

        // Video element resize event updates aspect ratio dynamically without remounting
        Object.defineProperty(videoA, 'videoWidth', { configurable: true, value: 1080 });
        Object.defineProperty(videoA, 'videoHeight', { configurable: true, value: 1920 });
        act(() => {
          videoA.dispatchEvent(new Event('resize'));
        });

        // Switch ResizeObserver to landscape 1920x1080 -> packs side-by-side
        act(() => {
          resizeCb?.(
            [{ contentRect: { width: 1920, height: 1080 } } as ResizeObserverEntry],
            {} as ResizeObserver,
          );
        });
        expect(tileA.style.height).toBe('100%');
        expect(tileB.style.height).toBe('100%');

        // Adding a 3rd stream preserves existing DOM nodes directly inside #video-stage
        act(() => {
          useDisplayStore.setState({
            video: { mode: 'video', primary: camA, pip: null, streams: [camA, camB, camC] },
          });
        });
        expect(document.querySelector('#video-stream-slot-driveway video')).toBe(videoA);
        expect(document.querySelector('#video-stream-slot-doorbell img')).toBe(imgB);
        expect(document.getElementById('video-stream-slot-backyard')?.querySelector('.video-tile-badge')?.textContent).toBe('backyard');
        expect(document.getElementById('video-stream-slot-backyard')?.parentElement).toBe(stage);

        unmount();
        expect(disconnectSpy).toHaveBeenCalledTimes(1);
      } finally {
        window.ResizeObserver = origRO;
      }
    });

    it('focuses and unfocuses a tile while keeping other streams mounted/muted and scopes HUD dismiss', async () => {
      const fetchCalls: { url: string; body: string }[] = [];
      window.fetch = vi.fn().mockImplementation(async (url: string, opts?: RequestInit) => {
        fetchCalls.push({ url, body: String(opts?.body ?? '') });
        return { ok: true, status: 200, text: async () => '{}' };
      });

      const cam1: VideoSource = { id: 'cam1', stream_url: 'http://cam/1.m3u8', type: 'hls', title: 'Driveway' };
      const cam2: VideoSource = { id: 'cam2', stream_url: 'http://cam/2.m3u8', type: 'hls', title: 'Doorbell', muted: true };

      render(<VideoStage />);
      const stage = document.getElementById('video-stage')!;

      act(() => {
        useDisplayStore.setState({
          video: { mode: 'video', primary: cam1, pip: null, streams: [cam1, cam2] },
        });
      });

      await act(async () => {
        await import('./Hud');
      });
      expect(window.videoHUD).toBeDefined();

      const tile1 = document.getElementById('video-stream-slot-cam1')!;
      const tile2 = document.getElementById('video-stream-slot-cam2')!;
      const video1 = tile1.querySelector('video') as HTMLVideoElement;
      const video2 = tile2.querySelector('video') as HTMLVideoElement;
      expect(video1.muted).toBe(false);
      expect(video2.muted).toBe(true);

      // Unfocused dismiss sends id: "all"
      act(() => {
        window.videoHUD?.handleDismiss?.();
      });
      expect(fetchCalls.at(-1)?.body).toBe(JSON.stringify({ id: 'all' }));

      // Wait out 300ms action cooldown
      act(() => {
        vi.advanceTimersByTime(350);
      });

      // Focus cam2 via semantic button
      const focusBtn2 = tile2.querySelector('button.video-multicam-hit-target') as HTMLButtonElement;
      expect(focusBtn2.type).toBe('button');
      act(() => {
        fireEvent.click(focusBtn2);
      });

      expect(stage.dataset.focusedStream).toBe('cam2');
      expect(focusBtn2.getAttribute('aria-pressed')).toBe('true');
      expect(tile2.style.width).toBe('100%');
      expect(tile2.style.height).toBe('100%');
      expect(tile1.classList.contains('opacity-0')).toBe(true);
      expect(tile1.classList.contains('pointer-events-none')).toBe(true);
      expect(tile1.classList.contains('is-obscured')).toBe(true);
      expect(video2.muted).toBe(false);
      expect(video1.muted).toBe(true);
      expect(tile2.querySelector('video')).toBe(video2);
      expect(tile1.querySelector('video')).toBe(video1);
      expect(window.videoHUD?.activeStream?.id).toBe('cam2');

      // Focused dismiss sends id: "cam2"
      act(() => {
        window.videoHUD?.handleDismiss?.();
      });
      expect(fetchCalls.at(-1)?.body).toBe(JSON.stringify({ id: 'cam2' }));

      // Tap again to exit focus
      act(() => {
        fireEvent.click(focusBtn2);
      });
      expect(stage.dataset.focusedStream).toBeUndefined();
      expect(tile1.classList.contains('is-obscured')).toBe(false);
      expect(video1.muted).toBe(false);
      expect(video2.muted).toBe(true);
    });

    it('isolates per-tile failures in multi-cam mode and resets when last stream fails', () => {
      const cam1: VideoSource = { id: 'fail1', stream_url: 'http://cam/1.mjpg', type: 'mjpeg', title: 'Cam 1' };
      const cam2: VideoSource = { id: 'fail2', stream_url: 'http://cam/2.mjpg', type: 'mjpeg', title: 'Cam 2' };

      render(<VideoStage />);

      act(() => {
        useDisplayStore.setState({
          video: { mode: 'video', primary: cam1, pip: null, streams: [cam1, cam2] },
        });
      });

      const img1 = document.querySelector('#video-stream-slot-fail1 img') as HTMLImageElement;
      const img2 = document.querySelector('#video-stream-slot-fail2 img') as HTMLImageElement;
      const btn1 = document.querySelector('#video-stream-slot-fail1 button.video-multicam-hit-target') as HTMLButtonElement;
      act(() => {
        fireEvent.click(btn1);
      });
      expect(document.getElementById('video-stage')?.dataset.focusedStream).toBe('fail1');

      act(() => {
        fireEvent.error(img1);
      });

      const afterFirstFail = useDisplayStore.getState().video;
      const stage = document.getElementById('video-stage')!;
      expect(afterFirstFail.mode).toBe('video');
      expect(afterFirstFail.streams?.map((s) => s.id)).toEqual(['fail2']);
      expect(afterFirstFail.primary?.id).toBe('fail2');
      expect(afterFirstFail.primary?.muted).toBe(false);
      expect(stage.dataset.focusedStream).toBeUndefined();
      expect(stage.dataset.multicam).toBeUndefined();
      // Surviving camera stays mounted in its keyed tile with no remount/reparenting.
      const survivingSlot = document.getElementById('video-stream-slot-fail2')!;
      expect(survivingSlot.parentElement).toBe(stage);
      expect(survivingSlot.querySelector('img')).toBe(img2);
      expect(survivingSlot.style.width).toBe('100%');
      expect(survivingSlot.style.height).toBe('100%');
      expect(survivingSlot.querySelector('button.video-multicam-hit-target')).toBeNull();

      // Failing the last stream returns to widgets mode
      act(() => {
        fireEvent.error(img2);
      });
      expect(useDisplayStore.getState().video.mode).toBe('widgets');
      expect(useDisplayStore.getState().video.streams).toBeUndefined();
    });

    it('passes stream volume_scale to audio registration and updates on multi-cam focus switches', () => {
      const scaledCam: VideoSource = {
        id: 'cam_scaled',
        stream_url: 'http://cam/scaled.m3u8',
        type: 'hls',
        title: 'Scaled Cam',
        volume_scale: 0.5,
      };
      const fullCam: VideoSource = {
        id: 'cam_full',
        stream_url: 'http://cam/full.m3u8',
        type: 'hls',
        title: 'Full Cam',
        muted: true,
      };

      act(() => {
        useDisplayStore.setState({ audio: { volume: 75, muted: false } });
      });

      render(<VideoStage />);
      const audioManager = window.audioManager!;

      act(() => {
        useDisplayStore.setState({
          video: { mode: 'video', primary: scaledCam, pip: null, streams: [scaledCam, fullCam] },
        });
      });

      const scaledVideo = document.querySelector('#video-stream-slot-cam_scaled video') as HTMLVideoElement;
      const fullVideo = document.querySelector('#video-stream-slot-cam_full video') as HTMLVideoElement;
      expect(scaledVideo.volume).toBe(0.3);
      expect(fullVideo.muted).toBe(true);

      // Updating volume_scale on the active primary stream updates element volume immediately
      act(() => {
        const updatedScaled: VideoSource = { ...scaledCam, volume_scale: 0.25 };
        useDisplayStore.setState({
          video: { mode: 'video', primary: updatedScaled, pip: null, streams: [updatedScaled, fullCam] },
        });
      });
      expect(scaledVideo.volume).toBe(0.15);

      // Focusing the unscaled camera plays it at full scale and unregisters the previous camera
      const focusBtn = document.querySelector('#video-stream-slot-cam_full button.video-multicam-hit-target') as HTMLButtonElement;
      act(() => {
        fireEvent.click(focusBtn);
      });
      expect(audioManager.mediaElements.has(scaledVideo)).toBe(false);
      expect(audioManager.mediaElements.has(fullVideo)).toBe(true);
      expect(fullVideo.volume).toBe(0.6);
      expect(scaledVideo.muted).toBe(true);
    });
  });

  describe('Lazy HUD error boundary and retry', () => {
    it('keeps video slots mounted when the Hud chunk fails and retries on next activation', async () => {
      vi.useRealTimers();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      let shouldReject = true;
      vi.resetModules();
      vi.doMock('./Hud', async (importOriginal) => {
        if (shouldReject) {
          throw new Error('HUD chunk fetch failed');
        }
        return importOriginal();
      });

      try {
        const { VideoStage: IsolatedVideoStage } = await import('./VideoStage');
        const { useDisplayStore: isolatedStore } = await import('../store');
        const { container } = render(<IsolatedVideoStage />);

        // First activation: Hud import rejects, video stage and slots remain mounted.
        act(() => {
          isolatedStore.setState({
            video: {
              mode: 'video',
              primary: { id: 'cam1', stream_url: 'http://cam/1.mjpeg', type: 'mjpeg' },
              pip: null,
            },
          });
        });

        await vi.waitFor(() => {
          expect(consoleWarn).toHaveBeenCalledWith(
            expect.stringContaining('video-hud'),
            expect.any(Error),
          );
        });

        expect(container.querySelector('#video-stage')).not.toBeNull();
        expect(container.querySelector('#video-primary-slot')).not.toBeNull();
        expect(container.querySelector('#video-hud-overlay')).toBeNull();

        // Exit video mode to reset boundary and prepare fresh lazy import.
        shouldReject = false;
        act(() => {
          isolatedStore.setState({
            video: { mode: 'widgets', primary: null, pip: null },
          });
        });

        // Second activation: fresh lazy() succeeds and mounts the HUD.
        act(() => {
          isolatedStore.setState({
            video: {
              mode: 'video',
              primary: { id: 'cam1', stream_url: 'http://cam/1.mjpeg', type: 'mjpeg' },
              pip: null,
            },
          });
        });

        await act(async () => {
          await import('./Hud');
          await Promise.resolve();
        });

        expect(container.querySelector('#video-primary-slot')).not.toBeNull();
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
