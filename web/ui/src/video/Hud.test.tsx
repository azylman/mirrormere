import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoSource } from '../sse/types';
import { useDisplayStore } from '../store';
import { Hud, VideoHUDController } from './Hud';
import { HudMuteIcon, HudNextIcon, HudPauseIcon, HudPlayIcon, HudPrevIcon, HudUnmuteIcon } from './HudIcons';
import { HudTopBar } from './HudTopBar';
import { HudTransportBar } from './HudTransportBar';
import { formatStreamTitle } from './api';
import { formatDuration } from './useStreamProgress';

function renderHud(props: React.ComponentProps<typeof Hud> = {}) {
  let stage: HTMLElement | null = null;
  let ctrl: VideoHUDController | null = null;
  const result = render(
    <div id="video-stage" ref={(el) => { stage = el; }}>
      <Hud controllerRef={(c) => { ctrl = c; }} {...props} />
    </div>,
  );
  return { ...result, getStage: () => stage!, getCtrl: () => ctrl };
}

function setVideo(primary: VideoSource | null, pip: VideoSource | null = null) {
  act(() => {
    useDisplayStore.setState({ video: { mode: primary || pip ? 'video' : 'widgets', primary, pip } });
  });
}

describe('Hud component and declarative decomposition', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    delete window.videoHUD;
    vi.useFakeTimers();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    delete window.videoHUD;
  });

  it('renders all HudIcon components and hits memoization cache', () => {
    function IconWrapper({ count }: { count: number }) {
      return (
        <div>
          <HudPlayIcon {...({ count } as unknown as object)} />
          <HudPauseIcon {...({ count } as unknown as object)} />
          <HudMuteIcon {...({ count } as unknown as object)} />
          <HudUnmuteIcon {...({ count } as unknown as object)} />
          <HudPrevIcon {...({ count } as unknown as object)} />
          <HudNextIcon {...({ count } as unknown as object)} />
        </div>
      );
    }
    const { container, rerender } = render(<IconWrapper count={1} />);
    expect(container.querySelectorAll('[data-slot="mask-icon"], [data-slot="icon"]')).toHaveLength(6);
    rerender(<IconWrapper count={2} />);
    expect(container.querySelectorAll('[data-slot="mask-icon"], [data-slot="icon"]')).toHaveLength(6);
  });

  describe('<Hud /> DOM rendering & hierarchy', () => {
    it('renders complete HUD overlay hierarchy, attaches window.videoHUD, responds to store updates, and stops propagation', () => {
      const mockFetch = vi.fn().mockResolvedValue({ ok: true });
      const { container, unmount, getCtrl } = renderHud({ fetch: mockFetch as unknown as typeof fetch });
      const expectedIds = [
        '#video-hud-overlay', '#video-hud-nav-bar', '#video-hud-back-btn', '#video-hud-home-btn',
        '#video-hud-title', '#video-hud-side-rail', '#video-hud-dismiss-btn', '#video-hud-volume-slider',
        '#video-hud-mute-btn', '#video-hud-mute-icon', '#video-hud-play-btn', '#video-hud-play-icon',
        '#video-hud-bottom-bar', '#video-hud-cc-btn', '#video-hud-prev-btn', '#video-hud-rewind-btn',
        '#video-hud-progress-container', '#video-hud-time-current', '#video-hud-progress-track',
        '#video-hud-progress-fill', '#video-hud-time-total', '#video-hud-forward-btn', '#video-hud-next-btn',
      ];
      for (const sel of expectedIds) expect(container.querySelector(sel)).not.toBeNull();
      expect(getCtrl()).toBeInstanceOf(VideoHUDController);
      expect(window.videoHUD).toBe(getCtrl());

      act(() => { useDisplayStore.setState({ audio: { volume: 45, muted: true } }); });
      expect(getCtrl()?.currentMuted).toBe(true);
      setVideo({ id: 'stream-1', title: 'Episode 1', stream_url: 'rtsp://test', type: 'webrtc', controllable: true, player_state: 'playing' });
      expect(getCtrl()?.activeStream?.id).toBe('stream-1');
      expect(document.getElementById('video-hud-title')?.textContent).toBe('Episode 1');

      fireEvent.pointerDown(container.querySelector('#video-hud-play-btn')!);
      for (const sel of ['#video-hud-bottom-bar', '#video-hud-nav-bar', '#video-hud-side-rail']) {
        fireEvent.pointerDown(container.querySelector(sel)!);
        fireEvent.touchStart(container.querySelector(sel)!);
      }
      fireEvent.pointerCancel(container.querySelector('#video-hud-volume-slider')!);
      fireEvent.touchEnd(container.querySelector('#video-hud-volume-slider')!);

      unmount();
      expect(window.videoHUD).toBeUndefined();
    });
  });

  it.each([
    [null, 'Live Video'],
    [{ id: 's1', stream_url: '', type: 'webrtc' as const }, 'Stream: s1'],
    [{ id: '', stream_url: '', type: 'webrtc' as const }, 'Live Video'],
    [{ id: 's1', stream_url: '', type: 'webrtc' as const, series: 'Severance', season: 1, episode: 9, title: 'The Grim Barbarity' }, 'Severance S1E9: The Grim Barbarity'],
    [{ id: 's1', stream_url: '', type: 'webrtc' as const, series: 'Severance', title: 'Pilot' }, 'Severance: Pilot'],
    [{ id: 's1', stream_url: '', type: 'webrtc' as const, title: 'Security Feed' }, 'Security Feed'],
  ])('formatStreamTitle(%j) -> %s', (source, want) => {
    expect(formatStreamTitle(source)).toBe(want);
  });

  it.each([[-10, '0:00'], [0, '0:00'], [65, '1:05'], [599, '9:59'], [3665, '1:01:05']] as const)('formatDuration(%d) -> %s', (sec, want) => {
    expect(formatDuration(sec)).toBe(want);
  });

  describe('Auto-fade lifecycle and stage gestures', () => {
    it('auto-fades after 5s and automatically shows/hides on activeStream changes', () => {
      const { container, getCtrl } = renderHud();
      const overlay = container.querySelector('#video-hud-overlay')!;
      expect(overlay.classList.contains('visible')).toBe(false);

      act(() => { getCtrl()?.showHUD(); });
      expect(overlay.classList.contains('visible')).toBe(true);
      act(() => { vi.advanceTimersByTime(4900); });
      expect(overlay.classList.contains('visible')).toBe(true);
      act(() => { vi.advanceTimersByTime(100); });
      expect(overlay.classList.contains('visible')).toBe(false);

      setVideo({ id: 'stream-auto-show', stream_url: '', type: 'webrtc' });
      expect(overlay.classList.contains('visible')).toBe(true);
      setVideo(null);
      expect(overlay.classList.contains('visible')).toBe(false);
    });

    it('handles single tap (immediate vs 250ms delay), rapid double-tap, and ignores PiP dock taps', () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      const { getStage } = renderHud({ fetch: mockFetch as unknown as typeof fetch });
      const stage = getStage();
      const overlay = document.getElementById('video-hud-overlay')!;

      fireEvent.pointerDown(stage, { clientX: 100, clientY: 100 });
      fireEvent.pointerUp(stage, { clientX: 100, clientY: 100 });
      expect(overlay.classList.contains('visible')).toBe(true);

      act(() => { vi.advanceTimersByTime(400); });
      setVideo({ id: 's1', stream_url: '', type: 'webrtc', player_state: 'idle' });
      fireEvent.pointerDown(stage, { clientX: 100, clientY: 100 });
      fireEvent.pointerUp(stage, { clientX: 100, clientY: 100 });
      expect(overlay.classList.contains('visible')).toBe(false);

      act(() => { vi.advanceTimersByTime(400); });
      setVideo({ id: 's1', stream_url: '', type: 'webrtc', controllable: true, player_state: 'playing' });
      act(() => { window.videoHUD?.showHUD(); vi.advanceTimersByTime(400); });
      fireEvent.pointerDown(stage, { clientX: 100, clientY: 100 });
      fireEvent.pointerUp(stage, { clientX: 100, clientY: 100 });
      expect(overlay.classList.contains('visible')).toBe(true);
      act(() => { vi.advanceTimersByTime(250); });
      expect(overlay.classList.contains('visible')).toBe(false);

      // Double-tap toggles playback.
      fireEvent.pointerDown(stage, { clientX: 100, clientY: 100 });
      fireEvent.pointerUp(stage, { clientX: 100, clientY: 100 });
      act(() => { vi.advanceTimersByTime(100); });
      fireEvent.pointerDown(stage, { clientX: 105, clientY: 102 });
      fireEvent.pointerUp(stage, { clientX: 105, clientY: 102 });
      expect(mockFetch).toHaveBeenCalledWith('api/video/action', expect.objectContaining({ body: JSON.stringify({ id: 's1', action: 'toggle_playback' }) }));

      // Tap inside PiP dock does not wake HUD.
      setVideo(null);
      let pipSlot!: HTMLElement;
      const pip = render(<div id="video-stage"><div className="video-pip-slot" ref={(el) => { if (el) pipSlot = el; }} /><Hud /></div>);
      const pipOverlay = pip.container.querySelector('#video-hud-overlay')!;
      fireEvent.pointerDown(pipSlot, { clientX: 10, clientY: 10 });
      fireEvent.pointerUp(pipSlot, { clientX: 10, clientY: 10 });
      expect(pipOverlay.classList.contains('visible')).toBe(false);
    });
  });

  describe('Transport controls, dismiss, and play/pause icon', () => {
    it('enforces 300ms in-flight lock and routes remote keys and control actions', () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      renderHud({ remoteUrl: 'http://sidecar:8080', fetch: mockFetch as unknown as typeof fetch });
      setVideo({ id: 's1', stream_url: '', type: 'webrtc', controllable: true, player_state: 'playing', control_url: 'http://test/control' });

      const rewindBtn = document.getElementById('video-hud-rewind-btn')!;
      fireEvent.click(rewindBtn);
      fireEvent.click(rewindBtn);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith('api/video/action', expect.objectContaining({ body: JSON.stringify({ id: 's1', action: 'rewind' }) }));

      const clicks: [string, string, Record<string, unknown>][] = [
        ['#video-hud-forward-btn', 'api/video/action', { id: 's1', action: 'fast_forward' }],
        ['#video-hud-back-btn', 'http://sidecar:8080/key', { key: 'back' }],
        ['#video-hud-home-btn', 'http://sidecar:8080/key', { key: 'home' }],
        ['#video-hud-play-btn', 'api/video/action', { id: 's1', action: 'toggle_playback' }],
        ['#video-hud-cc-btn', 'http://sidecar:8080/key', { key: 'cc' }],
        ['#video-hud-prev-btn', 'http://sidecar:8080/key', { key: 'prev' }],
        ['#video-hud-next-btn', 'http://sidecar:8080/key', { key: 'next' }],
      ];
      for (const [sel, url, body] of clicks) {
        act(() => { vi.advanceTimersByTime(350); });
        fireEvent.click(document.querySelector(sel)!);
        expect(mockFetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ body: JSON.stringify(body) }));
      }
    });

    it.each([
      { pip: { id: 'pip-1', stream_url: '', type: 'webrtc' as const }, wantId: 'all' },
      { pip: null, wantId: 'primary-1' },
    ])('handleDismiss sends id=$wantId', ({ pip, wantId }) => {
      const mockFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      renderHud({
        videoManager: { serverPrimary: { id: 'primary-1', stream_url: '', type: 'webrtc' }, serverPip: pip },
        fetch: mockFetch as unknown as typeof fetch,
      });
      fireEvent.click(document.getElementById('video-hud-dismiss-btn')!);
      expect(mockFetch).toHaveBeenCalledWith('api/video/dismiss', expect.objectContaining({ body: JSON.stringify({ id: wantId }) }));
    });

    it('toggles play and pause icon state from player_state', () => {
      const { container } = render(<Hud />);
      const base: VideoSource = { id: 's_pause', stream_url: 'http://test/stream', type: 'webrtc', controllable: true, player_state: 'paused' };
      setVideo(base);
      const btn = container.querySelector('#video-hud-play-btn')!;
      const icon = container.querySelector('#video-hud-play-icon')!;
      expect(btn.getAttribute('aria-label')).toBe('Play');
      expect(icon.getAttribute('data-icon')).toBe('play');
      setVideo({ ...base, player_state: 'playing' });
      expect(btn.getAttribute('aria-label')).toBe('Pause');
      expect(icon.getAttribute('data-icon')).toBe('pause');
    });
  });

  describe('Audio controls & progress scrubbing', () => {
    it('toggles mute and throttles/commits volume slider with 350ms server cooldown without reverting', () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      renderHud({ fetch: mockFetch as unknown as typeof fetch });
      const muteBtn = document.getElementById('video-hud-mute-btn')!;
      fireEvent.click(muteBtn);
      expect(mockFetch).toHaveBeenCalledWith('api/audio/mute', expect.objectContaining({ body: JSON.stringify({ muted: true }) }));
      act(() => { useDisplayStore.setState({ audio: { muted: true, volume: 75 } }); });
      expect(muteBtn.getAttribute('aria-pressed')).toBe('true');
      expect(document.getElementById('video-hud-mute-icon')!.dataset.icon).toBe('muted');
      act(() => { vi.advanceTimersByTime(350); });
      fireEvent.click(muteBtn);
      expect(mockFetch).toHaveBeenLastCalledWith('api/audio/mute', expect.objectContaining({ body: JSON.stringify({ muted: false }) }));

      mockFetch.mockClear();
      const sliderRoot = document.getElementById('video-hud-volume-slider')!;
      const input = sliderRoot.querySelector('input[type="range"]') as HTMLInputElement;
      const control = sliderRoot.firstElementChild as HTMLElement;
      vi.spyOn(control, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 48, width: 48, top: 0, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({}) });

      fireEvent.pointerDown(control, { clientX: 24, clientY: 20, button: 0, buttons: 1 });
      fireEvent.pointerMove(document, { clientX: 24, clientY: 15, buttons: 1 });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      act(() => { vi.advanceTimersByTime(200); });
      expect(mockFetch).toHaveBeenLastCalledWith('api/audio/volume', expect.objectContaining({ body: JSON.stringify({ volume: 85 }) }));
      fireEvent.pointerMove(document, { clientX: 24, clientY: 10, buttons: 1 });
      fireEvent.pointerUp(document, { clientX: 24, clientY: 10 });
      expect(mockFetch).toHaveBeenLastCalledWith('api/audio/volume', expect.objectContaining({ body: JSON.stringify({ volume: 90 }) }));

      act(() => { useDisplayStore.setState({ audio: { muted: false, volume: 50 } }); });
      expect(input.value).toBe('90');
      act(() => { vi.advanceTimersByTime(400); useDisplayStore.setState({ audio: { muted: false, volume: 50 } }); });
      expect(input.value).toBe('50');

      fireEvent.change(input, { target: { value: '92' } });
      act(() => { vi.advanceTimersByTime(500); });
      expect(input.value).toBe('92');
    });

    it('ticks progress at 1Hz and preserves 1-second seek precision on long streams', () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      renderHud({ fetch: mockFetch as unknown as typeof fetch });
      setVideo({ id: 's1', stream_url: '', type: 'webrtc', player_state: 'playing', controllable: true, duration: 100, position: 10 });
      act(() => { window.videoHUD?.showHUD(); });
      const timeCurrent = document.getElementById('video-hud-time-current')!;
      const track = document.getElementById('video-hud-progress-track')!;
      const input = track.querySelector('input[type="range"]') as HTMLInputElement;

      expect(document.getElementById('video-hud-time-total')!.textContent).toBe('1:40');
      act(() => { vi.advanceTimersByTime(2000); });
      expect(timeCurrent.textContent).toBe('0:12');
      fireEvent.change(input, { target: { value: '75' } });
      expect(mockFetch).toHaveBeenLastCalledWith('api/video/action', expect.objectContaining({ body: JSON.stringify({ id: 's1', action: 'seek', value: 75 }) }));
      act(() => { vi.advanceTimersByTime(1000); });
      expect(timeCurrent.textContent).toBe('1:16');

      setVideo({ id: 'movie', stream_url: '', type: 'webrtc', player_state: 'playing', controllable: true, duration: 7200, position: 0 });
      fireEvent.change(input, { target: { value: '3637' } });
      expect(mockFetch).toHaveBeenLastCalledWith('api/video/action', expect.objectContaining({ body: JSON.stringify({ id: 'movie', action: 'seek', value: 3637 }) }));
      expect(timeCurrent.textContent).toBe('1:00:37');
    });
  });

  describe('VideoHUDController wiring and action routing', () => {
    it('publishes controller via object ref and callback ref and clears on unmount', () => {
      const objRef = { current: null as VideoHUDController | null };
      const first = render(<Hud controllerRef={objRef} />);
      expect(objRef.current).toBeInstanceOf(VideoHUDController);
      first.unmount();
      expect(objRef.current).toBeNull();

      let seen: VideoHUDController | null = null;
      const second = render(<Hud controllerRef={(c) => { seen = c; }} />);
      expect(seen).toBeInstanceOf(VideoHUDController);
      second.unmount();
      expect(seen).toBeNull();
    });

    it('resolves activeStream across swapped manager, explicit stream, and lastVideoState', () => {
      const ctrl = new VideoHUDController();
      expect(ctrl.titleEl).toBeNull();
      const title = document.createElement('div');
      title.id = 'video-hud-title';
      document.body.appendChild(title);
      expect(ctrl.titleEl).toBe(title);

      const p1: VideoSource = { id: 'p1', stream_url: '', type: 'webrtc' };
      const pip1: VideoSource = { id: 'pip1', stream_url: '', type: 'webrtc' };
      ctrl.videoManager = { isSwapped: false, serverPrimary: p1, serverPip: pip1 };
      expect(ctrl.activeStream).toBe(p1);
      ctrl.videoManager.isSwapped = true;
      expect(ctrl.activeStream).toBe(pip1);
      ctrl.videoManager = null;
      ctrl.activeStream = p1;
      expect(ctrl.activeStream).toBe(p1);
      ctrl.activeStream = null;
      ctrl.lastVideoState = { mode: 'video', primary: p1, pip: pip1 };
      expect(ctrl.activeStream).toBe(p1);
      ctrl.lastVideoState = { mode: 'video', primary: null, pip: pip1 };
      expect(ctrl.activeStream).toBe(pip1);
      ctrl.handleAudioState();
      ctrl.destroy?.();
      ctrl.syncStream();
    });

    it('guards inactive dismiss/actions, routes remote rewind & seek, handles null audio, and awaits slow requests', async () => {
      let resolveSlow!: (v: { ok: boolean }) => void;
      const mockFetch = vi.fn().mockResolvedValue({ ok: true });
      const { getCtrl } = renderHud({ remoteUrl: 'http://remote-host', fetch: mockFetch as unknown as typeof fetch });
      const ctrl = getCtrl()!;

      act(() => { ctrl.handleDismiss?.(); ctrl.syncStream(); });
      await act(async () => { await ctrl.handleRewind?.(); });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(ctrl.isVisible).toBe(false);

      const audioBefore = useDisplayStore.getState().audio;
      act(() => { ctrl.handleAudioState(null); });
      expect(useDisplayStore.getState().audio).toBe(audioBefore);
      act(() => { ctrl.handleAudioState({ volume: 88, muted: false }); });
      expect(useDisplayStore.getState().audio.volume).toBe(88);

      setVideo({ id: 's_remote', stream_url: 'http://test/stream', type: 'webrtc', controllable: true });
      await act(async () => { await ctrl.handleRewind?.(); });
      expect(mockFetch).toHaveBeenLastCalledWith('http://remote-host/key', expect.objectContaining({ body: JSON.stringify({ key: 'rewind' }) }));
      act(() => { vi.advanceTimersByTime(350); });
      await act(async () => { await ctrl.handleSeek?.(42); });
      expect(mockFetch).toHaveBeenLastCalledWith('api/video/action', expect.objectContaining({ body: JSON.stringify({ id: 's_remote', action: 'seek', value: 42 }) }));

      // Awaiting slow request outlives 300ms window and releases guard only upon settlement.
      act(() => { vi.advanceTimersByTime(350); });
      mockFetch.mockImplementationOnce(() => new Promise((r) => { resolveSlow = r; }));
      let settled = false;
      let rewind: Promise<void> = Promise.resolve();
      act(() => { rewind = Promise.resolve(ctrl.handleRewind?.()).then(() => { settled = true; }); });
      await act(async () => { vi.advanceTimersByTime(500); await Promise.resolve(); });
      expect(settled).toBe(false);
      resolveSlow({ ok: true });
      await act(async () => { await rewind; });
      await act(async () => { await ctrl.handleNext?.(); });
      expect(mockFetch).toHaveBeenLastCalledWith('http://remote-host/key', expect.objectContaining({ body: JSON.stringify({ key: 'next' }) }));
    });
  });

  describe('HudTopBar and HudTransportBar subcomponents', () => {
    it('renders HudTopBar and HudTransportBar transitions, stopProp, Slider scrubbing, and pointerCancel', () => {
      const topProps = { titleText: 'Camera Front', volume: 50, onBack: vi.fn(), onHome: vi.fn(), onDismiss: vi.fn(), onVolumeInput: vi.fn(), onVolumeCommit: vi.fn(), onMuteToggle: vi.fn() };
      const top = render(<HudTopBar {...topProps} isMedia={false} isMuted={false} />);
      expect(top.container.querySelector('#video-hud-nav-bar')?.classList.contains('hidden')).toBe(true);
      fireEvent.pointerDown(top.container.querySelector('#video-hud-side-rail')!);
      fireEvent.touchStart(top.container.querySelector('#video-hud-side-rail')!);
      top.rerender(<HudTopBar {...topProps} isMedia={true} isMuted={true} />);
      expect(top.container.querySelector('#video-hud-mute-icon')?.getAttribute('data-icon')).toBe('muted');
      expect(top.container.querySelector('#video-hud-nav-bar')?.classList.contains('hidden')).toBe(false);
      fireEvent.pointerDown(top.container.querySelector('#video-hud-nav-bar')!);
      fireEvent.touchStart(top.container.querySelector('#video-hud-nav-bar')!);

      const onSeekPosition = vi.fn();
      const onSeekCommit = vi.fn();
      const onSeekCancel = vi.fn();
      const trProps = { hasProgress: true, currentPosition: 83, duration: 225, currentTimeStr: '1:23', totalTimeStr: '3:45', onCaptions: vi.fn(), onPrevious: vi.fn(), onRewind: vi.fn(), onFastForward: vi.fn(), onNext: vi.fn(), onSeekPosition, onSeekCommit, onSeekCancel };
      const tr = render(<HudTransportBar {...trProps} isPlaybackActive={false} isScrubbing={false} />);
      expect(tr.container.querySelector('#video-hud-bottom-bar')?.classList.contains('hidden')).toBe(true);
      tr.rerender(<HudTransportBar {...trProps} isPlaybackActive={true} isScrubbing={false} />);
      expect(tr.container.querySelector('[role="toolbar"]')).not.toBeNull();
      const track = tr.container.querySelector('#video-hud-progress-track')!;
      const sliderInput = track.querySelector('input[type="range"]')!;
      fireEvent.change(sliderInput, { target: { value: '120' } });
      fireEvent.pointerCancel(sliderInput);
      expect(onSeekPosition).toHaveBeenCalledWith(120);
      expect(onSeekCommit).toHaveBeenCalledWith(120);
      expect(onSeekCancel).toHaveBeenCalled();
      tr.rerender(<HudTransportBar {...trProps} isPlaybackActive={true} isScrubbing={true} />);
      expect(track.classList.contains('is-scrubbing')).toBe(true);
    });
  });
});
