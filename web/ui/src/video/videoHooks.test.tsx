import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoSource } from '../sse/types';
import { useHlsStream } from './useHlsStream';
import { useHudAutoFade } from './useHudAutoFade';
import { formatDuration, useStreamProgress } from './useStreamProgress';
import { useTouchForwarding } from './useTouchForwarding';
import { useVolumeSlider } from './useVolumeSlider';
import {
  applyZeroLatencyPlayoutDelay,
  safePlay,
  tryUnref,
  useWebRTCStream,
} from './useWebRTCStream';
import { WebRTCPrewarmPool } from './webrtcPrewarm';
import { FakeRTCPeerConnection } from '../test-utils/fakeRTCPeerConnection';

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

class FakeMediaStream {
  tracks: unknown[] = [];
  addTrack(t: unknown) { this.tracks.push(t); }
}

const okSdpFetch = (body = 'sdp-ok') => vi.fn().mockResolvedValue({ ok: true, text: async () => body });

function makePointerEvent(x: number, y: number, button = 0): React.PointerEvent {
  return {
    button,
    clientX: x,
    clientY: y,
    nativeEvent: new MouseEvent('pointerdown', { clientX: x, clientY: y }),
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as React.PointerEvent;
}

describe('useHlsStream', () => {
  it('does nothing when disabled or streamUrl is empty', () => {
    const video = document.createElement('video');
    const playSpy = vi.spyOn(video, 'play').mockResolvedValue(undefined);
    const { rerender } = renderHook<undefined, { enabled: boolean; stream: VideoSource }>(
      ({ enabled, stream }) => { useHlsStream({ videoRef: { current: video }, stream, enabled }); },
      { initialProps: { enabled: false, stream: { id: 's1', stream_url: 'http://test/stream.m3u8', type: 'hls' } } },
    );
    expect(video.src).toBe('');
    expect(playSpy).not.toHaveBeenCalled();

    rerender({ enabled: true, stream: { id: 's1', stream_url: '', type: 'hls' } });
    expect(video.src).toBe('');
  });

  it('warns on unsupported HLS, catches autoplay rejections, and cleans up on unmount', async () => {
    const video = document.createElement('video');
    video.canPlayType = vi.fn().mockReturnValue('');
    const rejection = new Error('Autoplay blocked');
    vi.spyOn(video, 'play').mockRejectedValue(rejection);
    const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(video, 'load').mockImplementation(() => {});
    const removeAttrSpy = vi.spyOn(video, 'removeAttribute');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { unmount } = renderHook(() => {
      useHlsStream({ videoRef: { current: video }, stream: { id: 's1', stream_url: 'http://test/stream.m3u8', type: 'hls' } });
    });
    await Promise.resolve();
    expect(video.src).toBe('http://test/stream.m3u8');
    expect(warnSpy).toHaveBeenCalledWith('[MirrormereVideo] HLS playback not natively supported');
    expect(warnSpy).toHaveBeenCalledWith('[MirrormereVideo] Playback prevented by browser autoplay policy:', rejection);

    unmount();
    expect(pauseSpy).toHaveBeenCalledOnce();
    expect(removeAttrSpy).toHaveBeenCalledWith('src');
    expect(loadSpy).toHaveBeenCalledOnce();
  });
});

describe('useWebRTCStream', () => {
  let activePC: FakeRTCPeerConnection | null = null;
  const makePCFactory = (configure?: (pc: FakeRTCPeerConnection) => void) =>
    function () {
      const pc = new FakeRTCPeerConnection();
      configure?.(pc);
      activePC = pc;
      return pc;
    } as unknown as typeof RTCPeerConnection;

  const MockPCFactory = makePCFactory();

  beforeEach(() => {
    vi.useFakeTimers();
    activePC = null;
    vi.stubGlobal('MediaStream', FakeMediaStream);
  });

  afterEach(() => { activePC = null; });

  it('does nothing when disabled', () => {
    renderHook(() => {
      useWebRTCStream({ videoRef: { current: document.createElement('video') }, stream: null, enabled: false, RTCPeerConnectionClass: MockPCFactory });
    });
    expect(activePC).toBeNull();
  });

  it('completes raw SDP negotiation, handles JSON SDP answer, and zeroes playoutDelayHint', async () => {
    const video = document.createElement('video');
    const onConnected = vi.fn();
    const fetchMock = okSdpFetch('v=0\r\no=server-answer\r\n');

    renderHook(() => {
      useWebRTCStream({ videoRef: { current: video }, stream: { id: 'cam1', stream_url: 'http://test/whep', type: 'webrtc' }, fetchFn: fetchMock, RTCPeerConnectionClass: MockPCFactory, onConnected });
    });
    const pc = activePC!;
    await act(async () => { await flushMicrotasks(); });
    expect(fetchMock).toHaveBeenCalledWith('http://test/whep', expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/sdp' } }));
    expect(pc.remoteDescription?.sdp).toContain('server-answer');

    const stream = new FakeMediaStream() as unknown as MediaStream;
    act(() => { pc.ontrack?.({ streams: [stream], track: { kind: 'video', id: 'vid1' } as MediaStreamTrack, receiver: pc.getReceivers()[0] } as unknown as RTCTrackEvent); });
    expect(video.srcObject).toBe(stream);
    expect((pc.getReceivers()[0] as { playoutDelayHint?: number }).playoutDelayHint).toBe(0);
    act(() => { pc.connectionState = 'connected'; pc.onconnectionstatechange?.(); });
    expect(onConnected).toHaveBeenCalledOnce();

    // JSON { sdp } answer with deferred ICE gathering and track-only MediaStream fallback.
    const jsonVideo = document.createElement('video');
    const jsonFetch = okSdpFetch(JSON.stringify({ sdp: 'v=0\r\no=json-answer\r\n' }));
    renderHook(() => {
      useWebRTCStream({ videoRef: { current: jsonVideo }, stream: { id: 'cam2', stream_url: 'http://test/whep', type: 'webrtc' }, fetchFn: jsonFetch, RTCPeerConnectionClass: makePCFactory((p) => { p.iceGatheringState = 'gathering'; }) });
    });
    const jsonPc = activePC!;
    await act(async () => { await Promise.resolve(); jsonPc.iceGatheringState = 'complete'; jsonPc.dispatchEvent('icegatheringstatechange'); await flushMicrotasks(); });
    expect(jsonPc.remoteDescription?.sdp).toBe('v=0\r\no=json-answer\r\n');
    act(() => { jsonPc.ontrack?.({ streams: [], track: { kind: 'video', id: 'v' } as MediaStreamTrack, receiver: jsonPc.getReceivers()[0] } as unknown as RTCTrackEvent); });
    expect(jsonVideo.srcObject).toBeInstanceOf(FakeMediaStream);
  });

  it('schedules exponential reconnects on HTTP failure and calls onFallback when exhausted', async () => {
    const onFallback = vi.fn();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 502 });

    renderHook(() => {
      useWebRTCStream({
        videoRef: { current: document.createElement('video') },
        stream: { id: 'cam-err', stream_url: 'http://test/whep', type: 'webrtc' },
        fetchFn: fetchMock,
        RTCPeerConnectionClass: MockPCFactory,
        maxReconnectAttempts: 2,
        reconnectBaseDelay: 100,
        reconnectBackoffFactor: 2,
        onFallback,
      });
    });

    for (const delay of [0, 100, 200]) {
      await act(async () => { if (delay) vi.advanceTimersByTime(delay); await flushMicrotasks(); });
    }
    expect(onFallback).toHaveBeenCalledOnce();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('reconnect attempts exhausted (2). Falling back.'));
  });

  it('manages disconnected grace timers, recovery clears, failed immediate reconnect, and ICE transitions', async () => {
    const fetchMock = okSdpFetch();
    const { unmount } = renderHook(() => {
      useWebRTCStream({ videoRef: { current: document.createElement('video') }, stream: { id: 'cam-grace', stream_url: 'http://test/whep', type: 'webrtc' }, fetchFn: fetchMock, RTCPeerConnectionClass: MockPCFactory, disconnectTimeout: 2000, reconnectBaseDelay: 100 });
    });
    const pc = activePC!;
    await act(async () => { await flushMicrotasks(); });

    // Recovery to connecting and connected both clear the grace timer.
    for (const recover of ['connecting', 'connected'] as const) {
      act(() => { pc.connectionState = 'disconnected'; pc.onconnectionstatechange?.(); });
      await act(async () => { vi.advanceTimersByTime(1000); });
      act(() => { pc.connectionState = recover; pc.onconnectionstatechange?.(); });
      await act(async () => { vi.advanceTimersByTime(2500); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }

    // Failed clears pending disconnect timer and reconnects immediately.
    act(() => { pc.connectionState = 'disconnected'; pc.onconnectionstatechange?.(); pc.connectionState = 'failed'; pc.onconnectionstatechange?.(); });
    await act(async () => { vi.advanceTimersByTime(100); await flushMicrotasks(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // ICE checking -> disconnected -> failed reconnects once (2nd backoff = 200ms).
    const pc2 = activePC!;
    act(() => { pc2.iceConnectionState = 'checking'; pc2.oniceconnectionstatechange?.(); pc2.iceConnectionState = 'disconnected'; pc2.oniceconnectionstatechange?.(); pc2.iceConnectionState = 'failed'; pc2.oniceconnectionstatechange?.(); });
    await act(async () => { vi.advanceTimersByTime(200); await flushMicrotasks(); });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Unmount during active disconnect timer closes cleanly without reconnect.
    act(() => { activePC!.connectionState = 'disconnected'; activePC!.onconnectionstatechange?.(); });
    unmount();
    await act(async () => { vi.advanceTimersByTime(5000); await flushMicrotasks(); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('uses 500ms ICE safety timer and handles constructor throw, audio tracks, and null videoRef', async () => {
    const fetchMock = okSdpFetch('sdp-ice-timeout');
    const videoRef = { current: document.createElement('video') as HTMLVideoElement | null };
    renderHook(() => {
      useWebRTCStream({ videoRef, stream: { id: 'cam-slow-ice', stream_url: 'http://test/whep', type: 'webrtc' }, fetchFn: fetchMock, RTCPeerConnectionClass: makePCFactory((p) => { p.iceGatheringState = 'gathering'; }) });
    });
    const pc = activePC!;
    await act(async () => { await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(500); await flushMicrotasks(); });
    expect(fetchMock).toHaveBeenCalledWith('http://test/whep', expect.anything());

    expect(() => {
      pc.ontrack?.({ streams: [], track: { kind: 'audio', id: 'a-1' } } as unknown as RTCTrackEvent);
      videoRef.current = null;
      pc.ontrack?.({ streams: [], track: { kind: 'video', id: 'v-1' } } as unknown as RTCTrackEvent);
    }).not.toThrow();

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ThrowingPC = function () { throw new Error('WebRTC not supported'); } as unknown as typeof RTCPeerConnection;
    renderHook(() => {
      useWebRTCStream({ videoRef: { current: document.createElement('video') }, stream: { id: 'cam-fail', stream_url: 'http://test/whep', type: 'webrtc' }, RTCPeerConnectionClass: ThrowingPC });
    });
    expect(warnSpy).toHaveBeenCalledWith('[MirrormereVideo] RTCPeerConnection initialization error:', expect.any(Error));
  });

  it.each(['createOffer', 'fetch', 'res.text'] as const)('aborts negotiation gracefully if unmounted during %s', async (stage) => {
    let resolvePending: (() => void) | null = null;
    const pcFactory = stage === 'createOffer'
      ? makePCFactory((p) => {
          p.createOffer = () => new Promise((res) => { resolvePending = () => { res({ type: 'offer', sdp: 'late-sdp' }); }; });
        })
      : MockPCFactory;
    const fetchMock = stage === 'fetch'
      ? vi.fn().mockImplementation(() => new Promise((res) => { resolvePending = () => { res({ ok: true, text: textSpy }); }; }))
      : stage === 'res.text'
        ? vi.fn().mockResolvedValue({ ok: true, text: () => new Promise<string>((r) => { resolvePending = () => { r('sdp-after-unmount'); }; }) })
        : okSdpFetch();
    const textSpy = vi.fn().mockResolvedValue('sdp-unmounted');

    const { unmount } = renderHook(() => {
      useWebRTCStream({ videoRef: { current: document.createElement('video') }, stream: { id: 'cam-u', stream_url: 'http://test/whep', type: 'webrtc' }, fetchFn: fetchMock, RTCPeerConnectionClass: pcFactory });
    });
    const pc = activePC!;
    const setLocalSpy = vi.spyOn(pc, 'setLocalDescription');
    const setRemoteSpy = vi.spyOn(pc, 'setRemoteDescription');
    if (stage !== 'createOffer') {
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    }
    if (stage === 'createOffer') {
      await act(async () => { resolvePending?.(); unmount(); await flushMicrotasks(); });
      expect(setLocalSpy).not.toHaveBeenCalled();
    } else {
      unmount();
      await act(async () => { resolvePending?.(); await flushMicrotasks(); });
      if (stage === 'fetch') expect(textSpy).not.toHaveBeenCalled();
      if (stage === 'res.text') expect(setRemoteSpy).not.toHaveBeenCalled();
    }
    expect(pc.closed).toBe(true);
  });

  it('claims a prewarmed connection before fresh RTCPeerConnection and falls back when claim is null', async () => {
    const video = document.createElement('video');
    const playSpy = vi.spyOn(video, 'play').mockResolvedValue(undefined);
    const onConnected = vi.fn();
    const prewarmedPC = new FakeRTCPeerConnection();
    const transceiver = prewarmedPC.addTransceiver('video', { direction: 'recvonly' });
    transceiver.receiver.playoutDelayHint = 5;
    const prewarmedStream = new FakeMediaStream() as unknown as MediaStream;
    const claimSpy = vi.fn(() => ({ url: 'http://test/prewarmed', pc: prewarmedPC as unknown as RTCPeerConnection, stream: prewarmedStream, createdAt: Date.now() }));
    const freshPCFactory = vi.fn(function () { return new FakeRTCPeerConnection(); }) as unknown as typeof RTCPeerConnection;
    const fetchMock = okSdpFetch('v=0\r\no=reconnect-answer\r\n');

    const { unmount } = renderHook(() => {
      useWebRTCStream({ videoRef: { current: video }, stream: { id: 'cam-warm', stream_url: 'http://test/prewarmed', type: 'webrtc' }, fetchFn: fetchMock, RTCPeerConnectionClass: freshPCFactory, prewarmPool: { claim: claimSpy } as unknown as WebRTCPrewarmPool, reconnectBaseDelay: 50, onConnected });
    });
    expect(claimSpy).toHaveBeenCalledWith('http://test/prewarmed');
    expect(freshPCFactory).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(video.srcObject).toBe(prewarmedStream);
    expect(transceiver.receiver.playoutDelayHint).toBe(0);
    expect(playSpy).toHaveBeenCalledOnce();
    expect(onConnected).toHaveBeenCalledOnce();

    claimSpy.mockReturnValueOnce(null as never);
    act(() => { prewarmedPC.setConnectionState('failed'); });
    await act(async () => { vi.advanceTimersByTime(50); await flushMicrotasks(); });
    expect(freshPCFactory).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    unmount();
    expect(prewarmedPC.closed).toBe(true);
    expect(video.srcObject).toBeNull();

    // Cold path when pool.claim returns null directly.
    const pool = new WebRTCPrewarmPool();
    const coldClaim = vi.spyOn(pool, 'claim');
    const coldFetch = okSdpFetch('v=0\r\no=cold-answer\r\n');
    renderHook(() => {
      useWebRTCStream({ videoRef: { current: document.createElement('video') }, stream: { id: 'cam-cold', stream_url: 'http://test/cold', type: 'webrtc' }, fetchFn: coldFetch, RTCPeerConnectionClass: MockPCFactory, prewarmPool: pool });
    });
    await act(async () => { await flushMicrotasks(); });
    expect(coldClaim).toHaveBeenCalledWith('http://test/cold');
    expect(coldFetch).toHaveBeenCalledWith('http://test/cold', expect.objectContaining({ method: 'POST' }));
  });
});

describe('WebRTC low-level helpers', () => {
  it.each([
    ['tryUnref(null)', tryUnref, null],
    ['tryUnref without unref', tryUnref, {}],
    ['applyZeroLatencyPlayoutDelay(null)', applyZeroLatencyPlayoutDelay, null],
    ['applyZeroLatencyPlayoutDelay without hint', applyZeroLatencyPlayoutDelay, {}],
    ['safePlay(null)', safePlay, null],
    ['safePlay without play()', safePlay, {}],
    ['safePlay non-promise', safePlay, { play: () => undefined }],
  ] as const)('tolerates missing capabilities: %s', (_name, fn, input) => {
    expect(() => { (fn as (v: unknown) => void)(input); }).not.toThrow();
  });

  it('invokes unref and zeroes existing playoutDelayHint', () => {
    const unrefSpy = vi.fn();
    tryUnref({ unref: unrefSpy });
    expect(unrefSpy).toHaveBeenCalledOnce();
    const receiver = { playoutDelayHint: 5 } as unknown as RTCRtpReceiver;
    applyZeroLatencyPlayoutDelay(receiver);
    expect((receiver as { playoutDelayHint?: number }).playoutDelayHint).toBe(0);
  });

  it.each([
    { name: 'retries muted once and succeeds', muted: false, errors: [{ name: 'NotAllowedError' }], wantMuted: true, wantCalls: 2, wantWarn: false },
    { name: 'logs secondary rejection without re-retry', muted: false, errors: [{ name: 'NotAllowedError' }, { name: 'NotAllowedError' }], wantMuted: true, wantCalls: 2, wantWarn: true },
    { name: 'warns without retry when already muted', muted: true, errors: [{ name: 'NotAllowedError' }], wantMuted: true, wantCalls: 1, wantWarn: true },
    { name: 'warns without retry on AbortError', muted: false, errors: [{ name: 'AbortError' }], wantMuted: false, wantCalls: 1, wantWarn: true },
  ])('safePlay $name', async ({ muted, errors, wantMuted, wantCalls, wantWarn }) => {
    const video = document.createElement('video');
    video.muted = muted;
    const playSpy = vi.spyOn(video, 'play');
    for (const e of errors) playSpy.mockRejectedValueOnce(Object.assign(new Error(e.name), e));
    playSpy.mockResolvedValue(undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    safePlay(video);
    await flushMicrotasks();
    expect(video.muted).toBe(wantMuted);
    expect(playSpy).toHaveBeenCalledTimes(wantCalls);
    expect(warnSpy.mock.calls).toHaveLength(wantWarn ? 1 : 0);
  });
});

describe('useTouchForwarding', () => {
  it.each([
    { name: 'disabled', enabled: false, button: 0 },
    { name: 'non-primary button', enabled: true, button: 2 },
  ])('ignores pointerdown when $name', ({ enabled, button }) => {
    const el = document.createElement('div');
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
    const customFetch = vi.fn().mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useTouchForwarding({ enabled, remoteUrl: 'http://sidecar/stream', mediaRef: { current: el }, customFetch }));
    result.current.onPointerDown(makePointerEvent(50, 50, button));
    expect(customFetch).not.toHaveBeenCalled();
  });

  it('distinguishes tap vs drag and sends up coordinates on cancel and window blur', () => {
    const el = document.createElement('div');
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => {} });
    const customFetch = vi.fn().mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useTouchForwarding({ enabled: true, remoteUrl: 'http://sidecar/stream', mediaRef: { current: el }, customFetch, throttleMs: 30 }));

    result.current.onPointerDown(makePointerEvent(50, 50));
    result.current.onPointerMove(makePointerEvent(55, 50));
    result.current.onPointerUp(makePointerEvent(55, 50));
    expect(customFetch).toHaveBeenCalledWith('http://sidecar/stream/touch', expect.objectContaining({ body: JSON.stringify({ action: 'tap', x: 0.55, y: 0.5 }) }));

    result.current.onPointerDown(makePointerEvent(10, 10));
    result.current.onPointerMove(makePointerEvent(50, 50));
    result.current.onPointerUp(makePointerEvent(50, 50));
    expect(customFetch).toHaveBeenLastCalledWith('http://sidecar/stream/touch', expect.objectContaining({ body: JSON.stringify({ action: 'up', x: 0.5, y: 0.5 }) }));

    result.current.onPointerDown(makePointerEvent(20, 20));
    result.current.onPointerCancel(makePointerEvent(20, 20));
    expect(customFetch).toHaveBeenLastCalledWith('http://sidecar/stream/touch', expect.objectContaining({ body: JSON.stringify({ action: 'up', x: 0.2, y: 0.2 }) }));

    result.current.onPointerDown(makePointerEvent(20, 20));
    window.dispatchEvent(new Event('blur'));
    expect(customFetch).toHaveBeenLastCalledWith('http://sidecar/stream/touch', expect.objectContaining({ body: JSON.stringify({ action: 'up', x: 0.5, y: 0.5 }) }));
  });
});

describe('useVolumeSlider', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('throttles slider input, commits on release, and debounces mute toggle by 300ms', () => {
    const customFetch = vi.fn().mockResolvedValue({ ok: true });
    const onUserActivity = vi.fn();
    const { result, unmount } = renderHook(() => useVolumeSlider({ volume: 50, muted: false, throttleInterval: 100, commitCooldown: 300, fetch: customFetch, onUserActivity }));

    act(() => { result.current.handleSliderInput({ target: { value: '60' } }); result.current.handleSliderInput({ target: { value: '70' } }); });
    expect(customFetch).toHaveBeenCalledTimes(1);
    expect(onUserActivity).toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(100); });
    expect(customFetch).toHaveBeenLastCalledWith('api/audio/volume', expect.objectContaining({ body: JSON.stringify({ volume: 70 }) }));

    const stopPropagation = vi.fn();
    act(() => {
      result.current.handleSliderInput({ target: { value: '72' } });
      result.current.handleSliderCommit({ stopPropagation, currentTarget: { value: '75' } } as unknown as React.SyntheticEvent);
    });
    expect(stopPropagation).toHaveBeenCalled();
    expect(result.current.volume).toBe(75);

    const stopMute = vi.fn();
    customFetch.mockClear();
    act(() => { result.current.handleMuteToggle({ stopPropagation: stopMute } as unknown as React.SyntheticEvent); result.current.handleMuteToggle(); });
    expect(stopMute).toHaveBeenCalled();
    expect(customFetch).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(300); result.current.handleMuteToggle(); });
    expect(customFetch).toHaveBeenCalledTimes(2);
    act(() => { result.current.handleSliderInput({ target: { value: '80' } }); result.current.handleSliderInput({ target: { value: '85' } }); });
    unmount();
  });
});

describe('useStreamProgress, formatDuration, and useHudAutoFade', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it.each([[-10, '0:00'], [NaN, '0:00'], [45, '0:45'], [125, '2:05'], [3665, '1:01:05']] as const)('formatDuration(%p) -> %p', (secs, want) => {
    expect(formatDuration(secs)).toBe(want);
  });

  it('ticks at 1Hz, supports seconds-resolution scrubbing/cancel, and guards idle/zero-duration streams', () => {
    const onSeek = vi.fn();
    const onUserActivity = vi.fn();
    const stream: VideoSource = { id: 'vod1', title: 'Movie', stream_url: 'http://test/vod', type: 'webrtc', player_state: 'playing', duration: 7200, position: 10, position_updated_at: Date.now() };
    const { result, rerender } = renderHook(({ s }: { s: VideoSource }) => useStreamProgress({ stream: s, isVisible: true, onSeek, onUserActivity }), { initialProps: { s: stream } });

    expect(result.current.hasProgress).toBe(true);
    expect(result.current.totalTimeStr).toBe('2:00:00');
    act(() => { vi.advanceTimersByTime(2000); });
    expect(result.current.currentPosition).toBe(12);

    act(() => { result.current.onScrubPosition(3637); });
    expect(result.current.isScrubbing).toBe(true);
    expect(onSeek).not.toHaveBeenCalled();
    act(() => { result.current.onScrubCancel(); });
    expect(result.current.currentPosition).toBe(12);

    act(() => { result.current.onScrubPosition(3600); result.current.onScrubCommit(3637); });
    expect(onSeek).toHaveBeenCalledWith(3637);
    expect(onUserActivity).toHaveBeenCalled();

    onSeek.mockClear();
    for (const bad of [{ ...stream, player_state: 'idle' as const }, { ...stream, duration: 0 }]) {
      rerender({ s: bad });
      expect(result.current.hasProgress).toBe(false);
      act(() => { result.current.onScrubPosition(40); result.current.onScrubCommit(40); });
      expect(onSeek).not.toHaveBeenCalled();
    }
  });

  it('manages auto-fade, toggleHUD, double-tap, and duplicate click suppression', () => {
    const stageEl = document.createElement('div');
    const onPlayPauseToggle = vi.fn();
    const { result } = renderHook(() => useHudAutoFade({ stageElement: stageEl, autoFadeTimeout: 5000, isPlaybackActive: true, onPlayPauseToggle }));
    expect(result.current.isVisible).toBe(false);

    act(() => { result.current.showHUD(); });
    expect(result.current.isVisible).toBe(true);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(result.current.isVisible).toBe(false);
    act(() => { result.current.toggleHUD(); });
    expect(result.current.isVisible).toBe(true);
    act(() => { result.current.toggleHUD(); });
    expect(result.current.isVisible).toBe(false);

    act(() => {
      stageEl.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100 }));
      stageEl.dispatchEvent(new MouseEvent('pointerup', { clientX: 100, clientY: 100 }));
      stageEl.dispatchEvent(new MouseEvent('click', { clientX: 100, clientY: 100 }));
      vi.advanceTimersByTime(100);
      stageEl.dispatchEvent(new MouseEvent('pointerdown', { clientX: 105, clientY: 102 }));
      stageEl.dispatchEvent(new MouseEvent('pointerup', { clientX: 105, clientY: 102 }));
    });
    expect(onPlayPauseToggle).toHaveBeenCalledOnce();
  });
});

describe('video/api helpers', () => {
  it.each([
    [null, 'Live Video'],
    [{ id: '' } as VideoSource, 'Live Video'],
    [{ id: 'cam1' } as VideoSource, 'Stream: cam1'],
    [{ title: 'Single Title' } as VideoSource, 'Single Title'],
    [{ series: 'Show', title: 'Ep' } as VideoSource, 'Show: Ep'],
    [{ series: 'Show', season: 2, episode: 5, title: 'Ep' } as VideoSource, 'Show S2E5: Ep'],
    [{ series: 'Show', season: 2 } as VideoSource, 'Show S2'],
    [{ episode: 5, title: 'Ep' } as VideoSource, 'E5: Ep'],
  ])('formatStreamTitle(%p) -> %p', async (source, want) => {
    const { formatStreamTitle } = await import('./api');
    expect(formatStreamTitle(source)).toBe(want);
  });

  it('posts video and audio actions with success and catch warnings', async () => {
    const { postVideoAction, postRemoteKey, postVideoDismiss, postAudioMute, postAudioVolume, postTouchEvent } = await import('./api');
    const okFetch = vi.fn().mockResolvedValue({ ok: true });
    const failFetch = vi.fn().mockRejectedValue(new Error('Network error'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    for (const f of [okFetch, failFetch]) {
      await postVideoAction({ id: 'v1', action: 'play' }, f);
      await postRemoteKey('http://remote', 'Enter', f);
      await postVideoDismiss({ id: 'v1' }, f);
      await postAudioMute({ muted: true }, f);
      await postAudioVolume({ volume: 80 }, f);
      await postTouchEvent('http://remote', 'tap', 10, 20, f);
    }
    expect(okFetch).toHaveBeenCalledTimes(6);
    expect(warnSpy).toHaveBeenCalled();
  });
});
