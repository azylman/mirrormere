import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRTCPeerConnection } from '../test-utils/fakeRTCPeerConnection';
import {
  WebRTCPrewarmPool,
  defaultPrewarmPool,
  resetDefaultPrewarmPool,
} from './webrtcPrewarm';

class FakeMediaStream {
  active = true;
  tracks: { kind: string; id: string; readyState?: string }[] = [];

  addTrack(track: { kind: string; id: string; readyState?: string }): void {
    this.tracks.push(track);
  }

  getTracks(): { kind: string; id: string; readyState?: string }[] {
    return this.tracks;
  }
}

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function setVisibilityState(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
}

function makeOkFetch(body = 'v=0\r\no=answer\r\n') {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    text: async () => body,
  });
}

describe('WebRTCPrewarmPool', () => {
  let createdPCs: FakeRTCPeerConnection[] = [];
  let nextIceGatheringState: RTCIceGatheringState = 'complete';

  const MockPCClass = function () {
    const pc = new FakeRTCPeerConnection();
    pc.iceGatheringState = nextIceGatheringState;
    createdPCs.push(pc);
    return pc;
  } as unknown as typeof RTCPeerConnection;

  beforeEach(() => {
    vi.useFakeTimers();
    createdPCs = [];
    nextIceGatheringState = 'complete';
    setVisibilityState('visible');
    vi.stubGlobal('MediaStream', FakeMediaStream);
  });

  afterEach(() => {
    resetDefaultPrewarmPool();
    setVisibilityState('visible');
  });

  it('prewarms a WHEP stream, zeroes playoutDelayHint, and hands off ownership on claim()', async () => {
    const fetchMock = makeOkFetch('v=0\r\no=server-answer\r\n');
    const pool = new WebRTCPrewarmPool({
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/cam1/whep');
    expect(pool.has('http://cam.local/cam1/whep')).toBe(true);
    expect(pool.size()).toBe(1);
    expect(createdPCs).toHaveLength(1);
    const pc = createdPCs[0]!;

    expect(pc.transceivers).toHaveLength(2);
    expect(pc.transceivers[0]?.kind).toBe('video');
    expect(pc.transceivers[0]?.direction).toBe('recvonly');
    expect(pc.transceivers[1]?.kind).toBe('audio');
    expect(pc.transceivers[1]?.direction).toBe('recvonly');
    expect(pc.transceivers[0]?.receiver.playoutDelayHint).toBe(0);

    // Before ontrack delivers a stream, claim() returns null without evicting.
    expect(pool.claim('http://cam.local/cam1/whep')).toBeNull();
    expect(pool.size()).toBe(1);

    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledWith(
      'http://cam.local/cam1/whep',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: 'v=0\r\no=mock\r\n',
      }),
    );
    expect(pc.remoteDescription).toEqual({
      type: 'answer',
      sdp: 'v=0\r\no=server-answer\r\n',
    });
    for (const receiver of pc.getReceivers()) {
      expect(receiver.playoutDelayHint).toBe(0);
    }

    const stream = new FakeMediaStream();
    stream.addTrack({ kind: 'video', id: 'v1', readyState: 'live' });
    pc.ontrack?.({
      streams: [stream as unknown as MediaStream],
      track: { kind: 'video', id: 'v1' } as MediaStreamTrack,
      receiver: pc.getReceivers()[0] as unknown as RTCRtpReceiver,
    });

    const claimed = pool.claim('http://cam.local/cam1/whep');
    expect(claimed).not.toBeNull();
    expect(claimed?.url).toBe('http://cam.local/cam1/whep');
    expect(claimed?.pc).toBe(pc);
    expect(claimed?.stream).toBe(stream);
    expect(typeof claimed?.createdAt).toBe('number');
    expect(pool.has('http://cam.local/cam1/whep')).toBe(false);
    expect(pool.size()).toBe(0);
    expect(pc.closed).toBe(false);
    expect(pc.ontrack).toBeNull();
    expect(pc.onconnectionstatechange).toBeNull();
    expect(pc.oniceconnectionstatechange).toBeNull();

    // Advancing past the TTL must not close the claimed connection.
    vi.advanceTimersByTime(30_000);
    expect(pc.closed).toBe(false);

    // Subsequent claim returns null.
    expect(pool.claim('http://cam.local/cam1/whep')).toBeNull();
  });

  it('parses JSON { sdp } answer and builds fallback MediaStream when event.streams is empty', async () => {
    const fetchMock = makeOkFetch(JSON.stringify({ sdp: 'v=0\r\no=json-answer\r\n' }));
    const pool = new WebRTCPrewarmPool({
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/json/whep');
    const pc = createdPCs[0]!;
    await flushMicrotasks();

    expect(pc.remoteDescription).toEqual({
      type: 'answer',
      sdp: 'v=0\r\no=json-answer\r\n',
    });

    pc.ontrack?.({
      streams: [],
      track: { kind: 'video', id: 'v1', readyState: 'live' } as MediaStreamTrack,
      receiver: pc.getReceivers()[0] as unknown as RTCRtpReceiver,
    });

    const claimed = pool.claim('http://cam.local/json/whep');
    expect(claimed?.stream).toBeInstanceOf(FakeMediaStream);
    expect((claimed?.stream as unknown as FakeMediaStream).tracks).toHaveLength(1);
  });

  it('is a no-op for empty URLs, zero maxEntries, duplicate URLs, and hidden documents', async () => {
    const fetchMock = makeOkFetch();
    const pool = new WebRTCPrewarmPool({
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('');
    pool.prewarm('   ');
    expect(pool.size()).toBe(0);

    setVisibilityState('hidden');
    pool.prewarm('http://cam.local/hidden/whep');
    expect(pool.size()).toBe(0);
    expect(createdPCs).toHaveLength(0);

    setVisibilityState('visible');
    pool.prewarm('http://cam.local/dup/whep');
    pool.prewarm('http://cam.local/dup/whep');
    expect(pool.size()).toBe(1);
    expect(createdPCs).toHaveLength(1);

    const zeroPool = new WebRTCPrewarmPool({
      maxEntries: 0,
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });
    zeroPool.prewarm('http://cam.local/zero/whep');
    expect(zeroPool.size()).toBe(0);
    expect(createdPCs).toHaveLength(1);

    await flushMicrotasks();
  });

  it('enforces maxEntries by evicting and closing the oldest connection', async () => {
    const fetchMock = makeOkFetch();
    const pool = new WebRTCPrewarmPool({
      maxEntries: 2,
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/1/whep');
    pool.prewarm('http://cam.local/2/whep');
    expect(pool.size()).toBe(2);
    expect(createdPCs).toHaveLength(2);

    pool.prewarm('http://cam.local/3/whep');
    expect(pool.size()).toBe(2);
    expect(createdPCs[0]!.closed).toBe(true);
    expect(createdPCs[1]!.closed).toBe(false);
    expect(createdPCs[2]!.closed).toBe(false);
    expect(pool.has('http://cam.local/1/whep')).toBe(false);
    expect(pool.has('http://cam.local/2/whep')).toBe(true);
    expect(pool.has('http://cam.local/3/whep')).toBe(true);

    await flushMicrotasks();
  });

  it('evicts and closes unclaimed connections when TTL expires', async () => {
    const fetchMock = makeOkFetch();
    const pool = new WebRTCPrewarmPool({
      ttlMs: 20_000,
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/ttl/whep');
    const pc = createdPCs[0]!;
    await flushMicrotasks();

    vi.advanceTimersByTime(19_999);
    expect(pool.has('http://cam.local/ttl/whep')).toBe(true);
    expect(pc.closed).toBe(false);

    vi.advanceTimersByTime(1);
    expect(pool.has('http://cam.local/ttl/whep')).toBe(false);
    expect(pool.size()).toBe(0);
    expect(pc.closed).toBe(true);
  });

  it('evicts stale entries detected via clock skew in has(), claim(), and prewarm()', async () => {
    const fetchMock = makeOkFetch();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const pool = new WebRTCPrewarmPool({
      ttlMs: 5_000,
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/skew/whep');
    const firstPC = createdPCs[0]!;
    await flushMicrotasks();

    // Advance wall clock past TTL without running timers.
    nowSpy.mockReturnValue(7_000);
    expect(pool.has('http://cam.local/skew/whep')).toBe(false);
    expect(firstPC.closed).toBe(true);

    pool.prewarm('http://cam.local/skew2/whep');
    const secondPC = createdPCs[1]!;
    await flushMicrotasks();
    nowSpy.mockReturnValue(13_000);
    expect(pool.claim('http://cam.local/skew2/whep')).toBeNull();
    expect(secondPC.closed).toBe(true);

    pool.prewarm('http://cam.local/skew3/whep');
    const thirdPC = createdPCs[2]!;
    await flushMicrotasks();
    nowSpy.mockReturnValue(20_000);
    pool.prewarm('http://cam.local/skew3/whep');
    expect(thirdPC.closed).toBe(true);
    expect(createdPCs).toHaveLength(4);
    expect(pool.size()).toBe(1);
  });

  it('waits for ICE gathering completion and caps wait at 500ms', async () => {
    nextIceGatheringState = 'gathering';
    const fetchMock = makeOkFetch();
    const pool = new WebRTCPrewarmPool({
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/ice-event/whep');
    const pc1 = createdPCs[0]!;
    await flushMicrotasks();
    expect(fetchMock).not.toHaveBeenCalled();

    pc1.iceGatheringState = 'complete';
    pc1.dispatchEvent('icegatheringstatechange');
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    pool.prewarm('http://cam.local/ice-timeout/whep');
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(500);
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('evicts on HTTP error, fetch rejection, and negotiation timeout', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const httpFailFetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    const httpPool = new WebRTCPrewarmPool({
      fetchFn: httpFailFetch,
      RTCPeerConnectionClass: MockPCClass,
    });
    httpPool.prewarm('http://cam.local/503/whep');
    await flushMicrotasks();
    expect(httpPool.size()).toBe(0);
    expect(createdPCs[0]!.closed).toBe(true);

    const rejectFetch = vi.fn().mockRejectedValue(new Error('network down'));
    const rejectPool = new WebRTCPrewarmPool({
      fetchFn: rejectFetch,
      RTCPeerConnectionClass: MockPCClass,
    });
    rejectPool.prewarm('http://cam.local/net-err/whep');
    await flushMicrotasks();
    expect(rejectPool.size()).toBe(0);
    expect(createdPCs[1]!.closed).toBe(true);

    let capturedSignal: AbortSignal | null | undefined;
    const hangingFetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal;
      return new Promise(() => {});
    });
    const timeoutPool = new WebRTCPrewarmPool({
      negotiationTimeoutMs: 5_000,
      fetchFn: hangingFetch,
      RTCPeerConnectionClass: MockPCClass,
    });
    timeoutPool.prewarm('http://cam.local/timeout/whep');
    await flushMicrotasks();
    expect(timeoutPool.size()).toBe(1);

    vi.advanceTimersByTime(5_000);
    expect(capturedSignal?.aborted).toBe(true);
    expect(timeoutPool.size()).toBe(0);
    expect(createdPCs[2]!.closed).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it('evicts automatically when connection or ICE state becomes failed or closed', async () => {
    const fetchMock = makeOkFetch();
    const pool = new WebRTCPrewarmPool({
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/fail/whep');
    const pc1 = createdPCs[0]!;
    await flushMicrotasks();
    pc1.setConnectionState('failed');
    expect(pool.has('http://cam.local/fail/whep')).toBe(false);
    expect(pc1.closed).toBe(true);

    pool.prewarm('http://cam.local/ice-closed/whep');
    const pc2 = createdPCs[1]!;
    await flushMicrotasks();
    pc2.setIceConnectionState('closed');
    expect(pool.has('http://cam.local/ice-closed/whep')).toBe(false);
    expect(pc2.closed).toBe(true);
  });

  it('evicts ended or inactive streams on claim() rather than handing them out', async () => {
    const fetchMock = makeOkFetch();
    const pool = new WebRTCPrewarmPool({
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/inactive/whep');
    const pc1 = createdPCs[0]!;
    await flushMicrotasks();
    const inactive = new FakeMediaStream();
    inactive.active = false;
    pc1.ontrack?.({
      streams: [inactive as unknown as MediaStream],
      track: { kind: 'video', id: 'v1' } as MediaStreamTrack,
      receiver: pc1.getReceivers()[0] as unknown as RTCRtpReceiver,
    });
    expect(pool.claim('http://cam.local/inactive/whep')).toBeNull();
    expect(pc1.closed).toBe(true);

    pool.prewarm('http://cam.local/ended/whep');
    const pc2 = createdPCs[1]!;
    await flushMicrotasks();
    const ended = new FakeMediaStream();
    ended.addTrack({ kind: 'video', id: 'v1', readyState: 'ended' });
    pc2.ontrack?.({
      streams: [ended as unknown as MediaStream],
      track: { kind: 'video', id: 'v1' } as MediaStreamTrack,
      receiver: pc2.getReceivers()[0] as unknown as RTCRtpReceiver,
    });
    expect(pool.claim('http://cam.local/ended/whep')).toBeNull();
    expect(pc2.closed).toBe(true);
  });

  it('aborts in-flight fetches, clears timers, and closes all connections on evict() and clear()', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const hangingFetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Promise(() => {});
    });

    const pool = new WebRTCPrewarmPool({
      maxEntries: 3,
      fetchFn: hangingFetch,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/a/whep');
    pool.prewarm('http://cam.local/b/whep');
    pool.prewarm('http://cam.local/c/whep');
    await flushMicrotasks();

    pool.evict('http://cam.local/missing/whep');
    pool.evict('http://cam.local/a/whep');
    expect(signals[0]?.aborted).toBe(true);
    expect(createdPCs[0]!.closed).toBe(true);
    expect(pool.size()).toBe(2);

    pool.clear();
    expect(signals[1]?.aborted).toBe(true);
    expect(signals[2]?.aborted).toBe(true);
    expect(createdPCs[1]!.closed).toBe(true);
    expect(createdPCs[2]!.closed).toBe(true);
    expect(pool.size()).toBe(0);
  });

  it('cleans up ICE gathering listeners when evicted mid-gathering', async () => {
    nextIceGatheringState = 'gathering';
    const fetchMock = makeOkFetch();
    const pool = new WebRTCPrewarmPool({
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/mid-ice/whep');
    const pc = createdPCs[0]!;
    await flushMicrotasks();
    expect(pc.listeners.icegatheringstatechange).toHaveLength(1);

    pool.evict('http://cam.local/mid-ice/whep');
    expect(pc.listeners.icegatheringstatechange).toHaveLength(0);
    expect(pc.closed).toBe(true);

    vi.advanceTimersByTime(10_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('handles missing RTCPeerConnection and throwing constructor safely', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const origPC = globalThis.RTCPeerConnection;
    vi.stubGlobal('RTCPeerConnection', undefined);
    const noPCPool = new WebRTCPrewarmPool();
    noPCPool.prewarm('http://cam.local/no-pc/whep');
    expect(noPCPool.size()).toBe(0);
    vi.stubGlobal('RTCPeerConnection', origPC);

    const ThrowingPC = function () {
      throw new Error('WebRTC disabled');
    } as unknown as typeof RTCPeerConnection;
    const throwingPool = new WebRTCPrewarmPool({ RTCPeerConnectionClass: ThrowingPC });
    throwingPool.prewarm('http://cam.local/throw/whep');
    expect(throwingPool.size()).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(
      '[MirrormereVideo] WebRTC prewarm RTCPeerConnection init error:',
      expect.any(Error),
    );
  });

  it('exports defaultPrewarmPool and resets it via resetDefaultPrewarmPool()', async () => {
    const fetchMock = makeOkFetch();
    vi.stubGlobal('RTCPeerConnection', MockPCClass);
    vi.stubGlobal('fetch', fetchMock);

    defaultPrewarmPool.prewarm('http://cam.local/default/whep');
    expect(defaultPrewarmPool.size()).toBe(1);
    await flushMicrotasks();

    resetDefaultPrewarmPool();
    expect(defaultPrewarmPool.size()).toBe(0);
    expect(createdPCs[0]!.closed).toBe(true);
  });

  it('survives audio transceiver failure and close() throwing', async () => {
    const AudioFailPC = function () {
      const pc = new FakeRTCPeerConnection();
      const origAdd = pc.addTransceiver.bind(pc);
      pc.addTransceiver = (kind: string, init?: RTCRtpTransceiverInit) => {
        if (kind === 'audio') {
          throw new Error('audio not supported');
        }
        return origAdd(kind, init);
      };
      pc.close = () => {
        pc.closed = true;
        throw new Error('already closed');
      };
      createdPCs.push(pc);
      return pc;
    } as unknown as typeof RTCPeerConnection;

    const pool = new WebRTCPrewarmPool({
      fetchFn: makeOkFetch(),
      RTCPeerConnectionClass: AudioFailPC,
    });
    pool.prewarm('http://cam.local/audio-fail/whep');
    expect(pool.size()).toBe(1);
    expect(createdPCs[0]!.transceivers).toHaveLength(1);
    await flushMicrotasks();

    expect(() => {
      pool.evict('http://cam.local/audio-fail/whep');
    }).not.toThrow();
    expect(pool.size()).toBe(0);
  });

  it('ignores stale callbacks after eviction and handles streams without getTracks', async () => {
    const fetchMock = makeOkFetch();
    const pool = new WebRTCPrewarmPool({
      fetchFn: fetchMock,
      RTCPeerConnectionClass: MockPCClass,
    });

    pool.prewarm('http://cam.local/bare-stream/whep');
    const pc1 = createdPCs[0]!;
    await flushMicrotasks();

    const bareStream = { addTrack: vi.fn() } as unknown as MediaStream;
    pc1.ontrack?.({
      streams: [bareStream],
      track: { kind: 'audio', id: 'a1' } as MediaStreamTrack,
      receiver: pc1.getReceivers()[1] as unknown as RTCRtpReceiver,
    });
    const claimed = pool.claim('http://cam.local/bare-stream/whep');
    expect(claimed?.stream).toBe(bareStream);

    // Hold references to handlers before evicting to verify stale callbacks are no-ops.
    pool.prewarm('http://cam.local/stale-cb/whep');
    const pc2 = createdPCs[1]!;
    const savedOnTrack = pc2.ontrack;
    const savedOnState = pc2.onconnectionstatechange;
    pool.evict('http://cam.local/stale-cb/whep');
    savedOnTrack?.({
      streams: [bareStream],
      track: { kind: 'video', id: 'v1' } as MediaStreamTrack,
      receiver: pc2.getReceivers()[0] as unknown as RTCRtpReceiver,
    });
    savedOnState?.(new Event('connectionstatechange'));
    await flushMicrotasks();
    expect(pool.size()).toBe(0);
  });

  it('stops negotiation cleanly when evicted mid-createOffer or mid-res.text()', async () => {
    let resolveOffer!: (desc: RTCSessionDescriptionInit) => void;
    const SlowOfferPC = function () {
      const pc = new FakeRTCPeerConnection();
      pc.createOffer = () => new Promise((res) => { resolveOffer = res; });
      createdPCs.push(pc);
      return pc;
    } as unknown as typeof RTCPeerConnection;

    const offerPool = new WebRTCPrewarmPool({
      fetchFn: makeOkFetch(),
      RTCPeerConnectionClass: SlowOfferPC,
    });
    offerPool.prewarm('http://cam.local/slow-offer/whep');
    const pc1 = createdPCs[0]!;
    const setLocalSpy = vi.spyOn(pc1, 'setLocalDescription');
    offerPool.evict('http://cam.local/slow-offer/whep');
    resolveOffer({ type: 'offer', sdp: 'v=0\r\n' });
    await flushMicrotasks();
    expect(setLocalSpy).not.toHaveBeenCalled();

    let resolveText!: (text: string) => void;
    const slowTextFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: () => new Promise<string>((res) => { resolveText = res; }),
    });
    const textPool = new WebRTCPrewarmPool({
      fetchFn: slowTextFetch,
      RTCPeerConnectionClass: MockPCClass,
    });
    textPool.prewarm('http://cam.local/slow-text/whep');
    const pc2 = createdPCs[1]!;
    const setRemoteSpy = vi.spyOn(pc2, 'setRemoteDescription');
    await flushMicrotasks();
    textPool.evict('http://cam.local/slow-text/whep');
    resolveText('v=0\r\no=late\r\n');
    await flushMicrotasks();
    expect(setRemoteSpy).not.toHaveBeenCalled();
  });
});
