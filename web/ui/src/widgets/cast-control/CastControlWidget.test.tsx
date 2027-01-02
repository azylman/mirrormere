import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneContext } from '../../carousel/PaneContext';
import { useDisplayStore } from '../../store';
import { useWidget } from '../../store/hooks';
import { renderWidget, seedWidget, widgetMeta } from '../../test-utils/widget';
import { CastControlWidget } from './CastControlWidget';
import { CastProgressBar } from './CastProgressBar';
import {
  MediaPlayerEntityFeature,
  applyOptimisticCastAction,
  dispatchCastAction,
  formatCastActionError,
  parseCastControlSnapshot,
  resolveActiveEntity,
  sortDevicesActiveFirst,
  stateDisplayLabel,
  statusDotClass,
  supportsCastFeature,
  type CastControlSnapshot,
  type CastDevice,
} from './castControlTypes';

const BASE_DEVICES: CastDevice[] = [
  {
    entity_id: 'media_player.speaker_a',
    label: 'Room A',
    state: 'idle',
    volume_level: 0.4,
    is_volume_muted: false,
  },
  {
    entity_id: 'media_player.speaker_b',
    label: 'Room B',
    state: 'playing',
    media_title: 'Night Drive',
    media_artist: 'Synth Wave',
    media_album: 'Neon',
    app_name: 'Music App',
    artwork_url: 'api/widgets/cast-1/artwork?entity_id=media_player.speaker_b&v=abcd1234',
    volume_level: 0.65,
    is_volume_muted: false,
    media_duration: 200,
    media_position: 50,
    media_position_updated_at: '2026-12-22T17:19:50Z',
    supported_features: 152511,
  },
  {
    entity_id: 'media_player.speaker_c',
    label: 'Room C',
    state: 'paused',
    media_title: 'Podcast Ep 1',
    media_artist: 'Host Name',
    app_name: 'Podcasts',
  },
];

function makeSnapshot(overrides: Partial<CastControlSnapshot> = {}): CastControlSnapshot {
  return {
    title: 'Cast Control',
    default_entity: 'media_player.speaker_a',
    ws_connected: true,
    last_updated: '2026-12-22T17:20:00Z',
    devices: BASE_DEVICES,
    ...overrides,
  };
}

describe('castControlTypes helpers', () => {
  it('parses valid snapshots and omits unavailable or unsafe optional fields', () => {
    expect(parseCastControlSnapshot(null)).toBeNull();
    expect(parseCastControlSnapshot('nope')).toBeNull();
    expect(parseCastControlSnapshot([])).toBeNull();
    expect(parseCastControlSnapshot({ devices: 'not-an-array' })).toBeNull();

    const parsed = parseCastControlSnapshot({
      title: '   ',
      default_entity: 'media_player.speaker_a',
      ws_connected: true,
      last_updated: '2026-12-22T17:20:00Z',
      devices: [
        'invalid',
        { label: 'Missing entity id', state: 'playing' },
        { entity_id: '   ', state: 'playing' },
        {
          entity_id: 'media_player.test_box',
          artwork_url: 'javascript:alert(1)',
          volume_level: 1.5,
          is_volume_muted: true,
          media_duration: Number.NaN,
          media_position: -1,
          media_position_updated_at: '',
          supported_features: 42,
        },
        {
          entity_id: 'media_player.safe_box',
          label: 'Safe Box',
          state: 'playing',
          artwork_url: 'api/widgets/cast-1/artwork?entity_id=media_player.safe_box&v=12345678',
          media_title: 'Track 1',
          media_artist: 'Artist 1',
          media_album: 'Album 1',
          app_name: 'Stream',
          volume_level: -0.2,
          media_duration: 180,
          media_position: 10,
          media_position_updated_at: '2026-12-22T17:00:00Z',
        },
        {
          entity_id: 'media_player.proto_rel',
          state: 'idle',
          artwork_url: '//evil.example/a.png',
        },
        {
          entity_id: 'media_player.abs_http',
          state: 'idle',
          artwork_url: 'https://evil.example/a.png',
        },
      ],
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.title).toBe('Cast Control');
    expect(parsed?.devices).toHaveLength(4);
    expect(parsed?.devices[0]).toEqual({
      entity_id: 'media_player.test_box',
      label: 'test box',
      state: 'unknown',
      volume_level: 1,
      is_volume_muted: true,
      media_position: -1,
      supported_features: 42,
    });
    expect(parsed?.devices[1]?.volume_level).toBe(0);
    expect(parsed?.devices[1]?.artwork_url).toBe('api/widgets/cast-1/artwork?entity_id=media_player.safe_box&v=12345678');
    expect(parsed?.devices[2]?.artwork_url).toBeUndefined();
    expect(parsed?.devices[3]?.artwork_url).toBeUndefined();

    const minimal = parseCastControlSnapshot({ devices: [{ entity_id: 'solo', state: 'off' }] });
    expect(minimal?.ws_connected).toBe(false);
    expect(minimal?.last_updated).toBe('');
    expect(minimal?.default_entity).toBeUndefined();
    expect(minimal?.devices[0]?.label).toBe('solo');
  });

  it('sorts devices active-first while preserving original relative order on ties', () => {
    const devices: CastDevice[] = [
      { entity_id: 'u1', label: 'U1', state: 'unavailable' },
      { entity_id: 'o1', label: 'O1', state: 'off' },
      { entity_id: 'i1', label: 'I1', state: 'idle' },
      { entity_id: 'pa1', label: 'PA1', state: 'paused' },
      { entity_id: 'pl1', label: 'PL1', state: 'playing' },
      { entity_id: 'b1', label: 'B1', state: 'buffering' },
      { entity_id: 'pl2', label: 'PL2', state: 'playing' },
      { entity_id: 'c1', label: 'C1', state: 'custom_state' },
      { entity_id: 'on1', label: 'ON1', state: 'on' },
      { entity_id: 'st1', label: 'ST1', state: 'standby' },
    ];
    expect(sortDevicesActiveFirst(devices).map((d) => d.entity_id)).toEqual([
      'pl1',
      'pl2',
      'b1',
      'pa1',
      'i1',
      'on1',
      'st1',
      'o1',
      'u1',
      'c1',
    ]);
  });

  it('resolves active entity with pinned > playing > paused > default_entity > first', () => {
    expect(resolveActiveEntity([], null, 'x')).toBeNull();
    expect(resolveActiveEntity(BASE_DEVICES, 'media_player.speaker_a', 'media_player.speaker_c')?.entity_id).toBe(
      'media_player.speaker_a',
    );
    expect(resolveActiveEntity(BASE_DEVICES, 'media_player.missing', 'media_player.speaker_a')?.entity_id).toBe(
      'media_player.speaker_b',
    );
    const noPlaying = BASE_DEVICES.filter((d) => d.state !== 'playing');
    expect(resolveActiveEntity(noPlaying, null, 'media_player.speaker_a')?.entity_id).toBe('media_player.speaker_c');
    const idleOnly: CastDevice[] = [
      { entity_id: 'a', label: 'A', state: 'idle' },
      { entity_id: 'b', label: 'B', state: 'off' },
    ];
    expect(resolveActiveEntity(idleOnly, null, 'b')?.entity_id).toBe('b');
    expect(resolveActiveEntity(idleOnly, null, 'missing')?.entity_id).toBe('a');
  });

  it('applies optimistic actions cleanly without mutating input', () => {
    const base: CastDevice = { entity_id: 'd1', label: 'D1', state: 'playing', volume_level: 0.5, is_volume_muted: false };
    expect(applyOptimisticCastAction(base, 'media_play_pause').state).toBe('paused');
    expect(applyOptimisticCastAction({ ...base, state: 'paused' }, 'media_play_pause').state).toBe('playing');
    expect(applyOptimisticCastAction({ ...base, state: 'idle' }, 'media_play').state).toBe('playing');
    expect(applyOptimisticCastAction(base, 'media_pause').state).toBe('paused');
    expect(applyOptimisticCastAction(base, 'media_stop').state).toBe('idle');
    expect(applyOptimisticCastAction({ ...base, state: 'off' }, 'turn_on').state).toBe('idle');
    expect(applyOptimisticCastAction({ ...base, state: 'playing' }, 'turn_on').state).toBe('playing');
    expect(applyOptimisticCastAction(base, 'turn_off').state).toBe('off');
    expect(applyOptimisticCastAction(base, 'volume_set', { volume_level: 0.8 }).volume_level).toBe(0.8);
    expect(applyOptimisticCastAction(base, 'volume_set', { volume_level: 2 }).volume_level).toBe(1);
    expect(applyOptimisticCastAction(base, 'volume_set')).toBe(base);
    expect(applyOptimisticCastAction(base, 'volume_mute', { is_volume_muted: true }).is_volume_muted).toBe(true);
    expect(applyOptimisticCastAction(base, 'volume_mute')).toBe(base);
    expect(applyOptimisticCastAction(base, 'volume_up').volume_level).toBe(0.55);
    expect(applyOptimisticCastAction({ entity_id: 'd2', label: 'D2', state: 'idle' }, 'volume_up').volume_level).toBe(0.55);
    expect(applyOptimisticCastAction(base, 'volume_down').volume_level).toBe(0.45);
    expect(applyOptimisticCastAction({ entity_id: 'd2', label: 'D2', state: 'idle' }, 'volume_down').volume_level).toBe(0.45);
    expect(applyOptimisticCastAction(base, 'media_next_track')).toBe(base);
    expect(applyOptimisticCastAction(base, 'media_previous_track')).toBe(base);
  });

  it('dispatches media_player actions and surfaces HTTP errors', async () => {
    const fetchOk = vi.fn(async () => new Response('{}', { status: 200 }));
    await dispatchCastAction('cast/1', 'media_player.x', 'volume_set', { volume_level: 0.7, entity_id: 'spoof' }, fetchOk);
    expect(fetchOk).toHaveBeenCalledWith('/api/widgets/cast%2F1/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        domain: 'media_player',
        service: 'volume_set',
        entity_id: 'media_player.x',
        service_data: { volume_level: 0.7, entity_id: 'media_player.x' },
      }),
    });

    const fetchErrBody = vi.fn(async () => new Response('forbidden entity', { status: 403 }));
    await expect(dispatchCastAction('cast-1', 'media_player.x', 'media_stop', undefined, fetchErrBody)).rejects.toThrow(
      'Action failed (HTTP 403): forbidden entity',
    );

    const fetchErrEmpty = vi.fn(async () => new Response('   ', { status: 500 }));
    await expect(dispatchCastAction('cast-1', 'media_player.x', 'media_stop', undefined, fetchErrEmpty)).rejects.toThrow(
      'Action failed (HTTP 500)',
    );

    const haNestedBody = JSON.stringify({
      status: 'error',
      error:
        'upstream error status: service call returned status 400: {"message":"Entity media_player.chromecast does not support action media_player.volume_set"}',
    });
    const fetchHaErr = vi.fn(async () => new Response(haNestedBody, { status: 502 }));
    await expect(dispatchCastAction('cast-1', 'media_player.chromecast', 'volume_set', { volume_level: 0.5 }, fetchHaErr)).rejects.toThrow(
      'Action failed (HTTP 502): Entity media_player.chromecast does not support action media_player.volume_set',
    );
  });

  it('checks MediaPlayerEntityFeature support with permissive undefined fallback', () => {
    const unknownFeatures: CastDevice = { entity_id: 'media_player.a', label: 'A', state: 'playing' };
    expect(supportsCastFeature(unknownFeatures, MediaPlayerEntityFeature.VOLUME_SET)).toBe(true);
    expect(supportsCastFeature(unknownFeatures, MediaPlayerEntityFeature.PAUSE)).toBe(true);

    const fixedVolume: CastDevice = {
      entity_id: 'media_player.chromecast',
      label: 'Chromecast',
      state: 'playing',
      supported_features: 152499,
    };
    expect(supportsCastFeature(fixedVolume, MediaPlayerEntityFeature.PAUSE)).toBe(true);
    expect(supportsCastFeature(fixedVolume, MediaPlayerEntityFeature.PREVIOUS_TRACK)).toBe(true);
    expect(supportsCastFeature(fixedVolume, MediaPlayerEntityFeature.NEXT_TRACK)).toBe(true);
    expect(supportsCastFeature(fixedVolume, MediaPlayerEntityFeature.STOP)).toBe(true);
    expect(supportsCastFeature(fixedVolume, MediaPlayerEntityFeature.PLAY)).toBe(true);
    expect(supportsCastFeature(fixedVolume, MediaPlayerEntityFeature.VOLUME_SET)).toBe(false);
    expect(supportsCastFeature(fixedVolume, MediaPlayerEntityFeature.VOLUME_MUTE)).toBe(false);

    const zeroFeatures: CastDevice = { entity_id: 'media_player.z', label: 'Z', state: 'idle', supported_features: 0 };
    expect(supportsCastFeature(zeroFeatures, MediaPlayerEntityFeature.PLAY)).toBe(false);
    expect(supportsCastFeature(zeroFeatures, MediaPlayerEntityFeature.VOLUME_MUTE)).toBe(false);
  });

  it('formats JSON error envelopes, nested HA messages, plain text, and empty bodies cleanly', () => {
    const nested = JSON.stringify({
      status: 'error',
      error:
        'upstream error status: service call returned status 400: {"message":"Entity media_player.chromecast does not support action media_player.volume_set"}',
    });
    expect(formatCastActionError(502, nested)).toBe(
      'Action failed (HTTP 502): Entity media_player.chromecast does not support action media_player.volume_set',
    );
    expect(formatCastActionError(400, JSON.stringify({ status: 'error', error: 'bad request' }))).toBe(
      'Action failed (HTTP 400): bad request',
    );
    expect(formatCastActionError(422, JSON.stringify({ error: '   ', message: 'invalid payload' }))).toBe(
      'Action failed (HTTP 422): invalid payload',
    );
    expect(formatCastActionError(502, JSON.stringify({ status: 'error' }))).toBe('Action failed (HTTP 502)');
    expect(formatCastActionError(502, 'upstream failed: {"message":"inner detail"}')).toBe(
      'Action failed (HTTP 502): inner detail',
    );
    expect(formatCastActionError(502, '{"error":"prefix {bad} {\\"message\\":\\"ok\\"}"}')).toBe(
      'Action failed (HTTP 502): ok',
    );
    expect(formatCastActionError(502, JSON.stringify({ error: 'outer {"message":"   "}' }))).toBe(
      'Action failed (HTTP 502): outer {"message":"   "}',
    );
    expect(formatCastActionError(403, '  forbidden entity  ')).toBe('Action failed (HTTP 403): forbidden entity');
    expect(formatCastActionError(500, '   ')).toBe('Action failed (HTTP 500)');
  });

  it('maps status dot classes and display labels across known and unknown states', () => {
    expect(statusDotClass('playing')).toBe('playing');
    expect(statusDotClass('buffering')).toBe('playing');
    expect(statusDotClass('paused')).toBe('paused');
    expect(statusDotClass('idle')).toBe('idle');
    expect(statusDotClass('on')).toBe('idle');
    expect(statusDotClass('off')).toBe('off');
    expect(statusDotClass('standby')).toBe('off');
    expect(statusDotClass('unavailable')).toBe('unavailable');

    expect(stateDisplayLabel('playing')).toBe('Playing');
    expect(stateDisplayLabel('buffering')).toBe('Buffering');
    expect(stateDisplayLabel('paused')).toBe('Paused');
    expect(stateDisplayLabel('idle')).toBe('Ready to cast');
    expect(stateDisplayLabel('on')).toBe('Ready to cast');
    expect(stateDisplayLabel('off')).toBe('Off');
    expect(stateDisplayLabel('standby')).toBe('Off');
    expect(stateDisplayLabel('unavailable')).toBe('Unavailable');
    expect(stateDisplayLabel('weird')).toBe('Unknown');
  });
});

describe('CastProgressBar', () => {
  beforeEach(() => {
    useDisplayStore.setState({ visibility: { visible: true } });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T17:20:00Z'));
  });

  afterEach(() => {
    delete document.body.dataset.animating;
    vi.useRealTimers();
  });

  it('hides when duration is missing or non-positive', () => {
    const { container, rerender } = render(<CastProgressBar state="playing" />);
    expect(container.firstChild).toBeNull();
    rerender(<CastProgressBar state="playing" mediaDuration={0} mediaPosition={0} />);
    expect(container.firstChild).toBeNull();
    rerender(<CastProgressBar state="playing" mediaDuration={-10} />);
    expect(container.firstChild).toBeNull();
  });

  it('ticks at 1Hz when playing and visible, pauses on hidden tab, and formats hours', () => {
    const { container, rerender } = render(
      <CastProgressBar
        state="playing"
        mediaDuration={3725}
        mediaPosition={10}
        mediaPositionUpdatedAt="2026-12-22T17:20:00Z"
      />,
    );
    const readTimes = () => Array.from(container.querySelectorAll('.cast-progress-time')).map((el) => el.textContent);
    expect(readTimes()).toEqual(['0:10', '1:02:05']);

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(readTimes()).toEqual(['0:13', '1:02:05']);

    act(() => {
      useDisplayStore.setState({ visibility: { visible: false } });
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(readTimes()).toEqual(['0:13', '1:02:05']);

    rerender(
      <CastProgressBar
        state="paused"
        mediaDuration={100}
        mediaPosition={120}
        mediaPositionUpdatedAt="invalid-date"
      />,
    );
    expect(readTimes()).toEqual(['1:40', '1:40']);
    const bar = container.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('100');

    rerender(<CastProgressBar state="idle" mediaDuration={100} />);
    expect(readTimes()).toEqual(['0:00', '1:40']);
  });

  it('pauses ticking and commits zero re-renders while off-pane or during animations', () => {
    const commits = vi.fn();
    const { container, rerender } = render(
      <PaneContext.Provider value={{ isCurrentPane: false, paneIndex: 1 }}>
        <Profiler id="cast-bar" onRender={commits}>
          <CastProgressBar
            state="playing"
            mediaDuration={200}
            mediaPosition={10}
            mediaPositionUpdatedAt="2026-12-22T17:20:00Z"
          />
        </Profiler>
      </PaneContext.Provider>,
    );
    const readTimes = () => Array.from(container.querySelectorAll('.cast-progress-time')).map((el) => el.textContent);
    commits.mockClear();

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(readTimes()).toEqual(['0:10', '3:20']);
    expect(commits).toHaveBeenCalledTimes(0);

    // Move to active pane while animating -> elapsed refreshes on activation, periodic ticks stay suppressed
    document.body.dataset.animating = '1';
    rerender(
      <PaneContext.Provider value={{ isCurrentPane: true, paneIndex: 0 }}>
        <Profiler id="cast-bar" onRender={commits}>
          <CastProgressBar
            state="playing"
            mediaDuration={200}
            mediaPosition={10}
            mediaPositionUpdatedAt="2026-12-22T17:20:00Z"
          />
        </Profiler>
      </PaneContext.Provider>,
    );
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(readTimes()).toEqual(['0:15', '3:20']);
    commits.mockClear();

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(readTimes()).toEqual(['0:15', '3:20']);
    expect(commits).toHaveBeenCalledTimes(0);

    // Animation ends -> next tick resumes updates (5s off-pane + 4s animating + 1s resumed = 10s elapsed)
    document.body.dataset.animating = '0';
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(readTimes()).toEqual(['0:20', '3:20']);
    expect(commits).toHaveBeenCalledTimes(1);
  });
});

describe('CastControlWidget', () => {
  beforeEach(() => {
    useDisplayStore.setState({ visibility: { visible: true } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  });

  it('renders explicit error, loading, and empty states', () => {
    seedWidget('cast-1', widgetMeta('cast-control'), undefined, 'error');
    const { container, rerender } = renderWidget(CastControlWidget, 'cast-1', 'cast-control');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Unable to load Cast Control');

    act(() => {
      seedWidget('cast-1', widgetMeta('cast-control'), undefined, 'loading');
    });
    rerender(<CastControlWidget id="cast-1" type="cast-control" />);
    expect(container.textContent).toContain('Loading Cast Control...');

    act(() => {
      seedWidget('cast-1', widgetMeta('cast-control'), makeSnapshot({ devices: [], ws_connected: false }));
    });
    rerender(<CastControlWidget id="cast-1" type="cast-control" />);
    expect(container.textContent).toContain('No cast devices configured');
    expect(container.textContent).toContain('Waiting for connection');
  });

  it('renders active-first pills, pins selected device, and falls back on artwork error', () => {
    seedWidget('cast-1', widgetMeta('cast-control'), makeSnapshot({ ws_connected: false }));
    const { container, getByRole } = renderWidget(CastControlWidget, 'cast-1', 'cast-control');

    const pillStrip = container.querySelector('.cast-pill-strip')!;
    expect(pillStrip.hasAttribute('data-prevent-screen-swipe')).toBe(true);
    expect(pillStrip.getAttribute('data-scrollable')).toBe('true');
    expect(container.querySelector('.cast-offline-badge')?.textContent).toBe('Reconnecting');

    const pills = Array.from(container.querySelectorAll('.cast-pill'));
    expect(pills.map((el) => el.getAttribute('data-entity-id'))).toEqual([
      'media_player.speaker_b',
      'media_player.speaker_c',
      'media_player.speaker_a',
    ]);
    expect(pills[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.cast-track-title')?.textContent).toBe('Night Drive');
    expect(container.querySelector('.cast-app-badge')?.textContent).toBe('Music App');

    // Trigger image error -> falls back to inline SVG
    const art = container.querySelector('.cast-art-img') as HTMLImageElement;
    fireEvent.error(art);
    expect(container.querySelector('.cast-art-fallback')).not.toBeNull();

    // Pin Room C (paused, no volume_level)
    fireEvent.click(pills[1]!);
    expect(container.querySelector('.cast-track-title')?.textContent).toBe('Podcast Ep 1');
    expect(container.querySelector('.cast-volume-unavailable')?.textContent).toBe('Vol —');

    // Update store with Room B still playing -> pinned Room C stays focused
    act(() => {
      seedWidget(
        'cast-1',
        widgetMeta('cast-control'),
        makeSnapshot({
          last_updated: '2026-12-22T17:20:05Z',
          devices: [
            { ...BASE_DEVICES[0]! },
            { ...BASE_DEVICES[1]!, media_title: 'New Track' },
            { ...BASE_DEVICES[2]! },
          ],
        }),
      );
    });
    expect(container.querySelector('.cast-track-title')?.textContent).toBe('Podcast Ep 1');
    expect(getByRole('toolbar', { name: 'Playback controls' }).hasAttribute('data-prevent-screen-swipe')).toBe(true);
  });

  it('dispatches transport, mute, and debounced/committed volume actions with optimistic updates', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    seedWidget('cast-1', widgetMeta('cast-control'), makeSnapshot());
    const { container, getByRole, unmount } = renderWidget(CastControlWidget, 'cast-1', 'cast-control');

    fireEvent.click(getByRole('button', { name: 'Pause' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/widgets/cast-1/action',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            domain: 'media_player',
            service: 'media_play_pause',
            entity_id: 'media_player.speaker_b',
            service_data: { entity_id: 'media_player.speaker_b' },
          }),
        }),
      );
    });
    expect(getByRole('button', { name: 'Play' })).toBeTruthy();

    fireEvent.click(getByRole('button', { name: 'Previous track' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    fireEvent.click(getByRole('button', { name: 'Next track' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    });
    fireEvent.click(getByRole('button', { name: 'Stop' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(4);
    });
    fireEvent.click(getByRole('button', { name: 'Mute' }));
    await waitFor(() => {
      expect(getByRole('button', { name: 'Unmute' })).toBeTruthy();
    });

    // Volume slider: Base UI Slider root has swipe guard, inner range input drives immediate commits,
    // and pointer drags on the control exercise the 150ms debounce and unmount cleanup.
    const slider = container.querySelector('.cast-volume-slider')!;
    expect(slider.hasAttribute('data-prevent-screen-swipe')).toBe(true);
    const rangeInput = slider.querySelector('input[type="range"]') as HTMLInputElement;
    expect(rangeInput).not.toBeNull();
    const control = slider.firstElementChild as HTMLElement;
    expect(control).not.toBeNull();
    const controlRect = {
      left: 0, right: 100, width: 100, top: 0, bottom: 48, height: 48, x: 0, y: 0, toJSON: () => ({}),
    };
    vi.spyOn(control, 'getBoundingClientRect').mockReturnValue(controlRect);
    vi.useFakeTimers();
    try {
      const getVolCalls = () => fetchMock.mock.calls
        .map((call) => JSON.parse(String((call as unknown as [string, RequestInit])[1].body)) as { service: string; service_data: { volume_level?: number } })
        .filter((body) => body.service === 'volume_set');

      // Immediate input-change commits synchronously and cancels pending debounce timer (no duplicate send).
      fireEvent.change(rangeInput, { target: { value: '0.82' } });
      expect(container.querySelector('.cast-volume-value')?.textContent).toBe('82%');
      expect(getVolCalls()).toHaveLength(1);
      expect(getVolCalls()[0]?.service_data.volume_level).toBe(0.82);
      await act(async () => {
        vi.advanceTimersByTime(160);
        await Promise.resolve();
      });
      expect(getVolCalls()).toHaveLength(1);

      // Second immediate input-change sends exactly one call with the new volume.
      fireEvent.change(rangeInput, { target: { value: '0.3' } });
      expect(getVolCalls()).toHaveLength(2);
      expect(getVolCalls()[1]?.service_data.volume_level).toBe(0.3);

      // Pointer drag without release is debounced by 150ms.
      fireEvent.pointerDown(control, { clientX: 40, button: 0, buttons: 1 });
      fireEvent.pointerMove(document, { clientX: 55, buttons: 1 });
      expect(container.querySelector('.cast-volume-value')?.textContent).toBe('55%');
      await act(async () => {
        vi.advanceTimersByTime(100);
        await Promise.resolve();
      });
      expect(getVolCalls()).toHaveLength(2);
      await act(async () => {
        vi.advanceTimersByTime(60);
        await Promise.resolve();
      });
      expect(getVolCalls()).toHaveLength(3);
      expect(getVolCalls()[2]?.service_data.volume_level).toBe(0.55);

      // Unmounting while a drag debounce timer is pending cancels the send.
      fireEvent.pointerMove(document, { clientX: 90, buttons: 1 });
      expect(container.querySelector('.cast-volume-value')?.textContent).toBe('90%');
      expect(getVolCalls()).toHaveLength(3);
      unmount();
      await act(async () => {
        vi.advanceTimersByTime(200);
        await Promise.resolve();
      });
      expect(getVolCalls()).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rolls back optimistic state on action failure and allows dismissing the error banner', async () => {
    const fetchMock = vi.fn(async () => new Response('boom', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    seedWidget('cast-1', widgetMeta('cast-control'), makeSnapshot());
    const { getByRole, queryByRole } = renderWidget(CastControlWidget, 'cast-1', 'cast-control');

    fireEvent.click(getByRole('button', { name: 'Pause' }));
    await waitFor(() => {
      expect(getByRole('alert').textContent).toContain('Action failed (HTTP 502): boom');
    });
    // Rolled back to playing
    expect(getByRole('button', { name: 'Pause' })).toBeTruthy();

    fireEvent.click(getByRole('button', { name: 'Dismiss error' }));
    expect(queryByRole('alert')).toBeNull();

    // Non-Error rejection path
    fetchMock.mockRejectedValueOnce('network drop');
    fireEvent.click(getByRole('button', { name: 'Stop' }));
    await waitFor(() => {
      expect(getByRole('alert').textContent).toContain('Unable to control device.');
    });
  });

  it('auto-dismisses actionError after 8 seconds and clears it immediately on device switch', async () => {
    vi.useFakeTimers();
    try {
      const haErrBody = JSON.stringify({
        status: 'error',
        error: 'upstream error status: service call returned status 400: {"message":"Action unsupported"}',
      });
      const fetchMock = vi.fn(async () => new Response(haErrBody, { status: 502 }));
      vi.stubGlobal('fetch', fetchMock);
      seedWidget('cast-1', widgetMeta('cast-control'), makeSnapshot());
      const { container, getByRole, queryByRole } = renderWidget(CastControlWidget, 'cast-1', 'cast-control');

      fireEvent.click(getByRole('button', { name: 'Pause' }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(getByRole('alert').textContent).toContain('Action failed (HTTP 502): Action unsupported');

      // Still visible before 8 seconds
      act(() => {
        vi.advanceTimersByTime(7999);
      });
      expect(queryByRole('alert')).not.toBeNull();

      // Auto-dismisses at 8 seconds
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(queryByRole('alert')).toBeNull();

      // Trigger another error, then switch device pill -> clears immediately
      fireEvent.click(getByRole('button', { name: 'Stop' }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(queryByRole('alert')).not.toBeNull();

      const otherPill = container.querySelector('.cast-pill[data-entity-id="media_player.speaker_c"]') as HTMLButtonElement;
      fireEvent.click(otherPill);
      expect(queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('pins the auto-selected device and clears actionError when tapping its already-highlighted pill', async () => {
    const fetchMock = vi.fn(async () => new Response('boom', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    const pausedAndIdle: CastDevice[] = [
      { ...BASE_DEVICES[0]! },
      { ...BASE_DEVICES[2]!, supported_features: MediaPlayerEntityFeature.PLAY | MediaPlayerEntityFeature.STOP },
    ];
    seedWidget('cast-1', widgetMeta('cast-control'), makeSnapshot({ devices: pausedAndIdle }));
    const { container, getByRole, queryByRole } = renderWidget(CastControlWidget, 'cast-1', 'cast-control');

    // Without a pin, speaker_c (paused) is auto-selected over speaker_a (idle).
    const activePill = container.querySelector('.cast-pill[data-entity-id="media_player.speaker_c"]') as HTMLButtonElement;
    expect(activePill.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.cast-track-title')?.textContent).toBe('Podcast Ep 1');

    // Tapping the already-highlighted pill before any action must pin it and keep it pressed.
    fireEvent.click(activePill);
    expect(activePill.getAttribute('aria-pressed')).toBe('true');

    // Push a store update where speaker_b starts playing -> pinned speaker_c stays selected.
    act(() => {
      seedWidget(
        'cast-1',
        widgetMeta('cast-control'),
        makeSnapshot({
          last_updated: '2026-12-22T17:20:05Z',
          devices: BASE_DEVICES,
        }),
      );
    });
    expect(container.querySelector('.cast-track-title')?.textContent).toBe('Podcast Ep 1');
    expect(container.querySelector('.cast-pill[data-entity-id="media_player.speaker_c"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.cast-pill[data-entity-id="media_player.speaker_b"]')?.getAttribute('aria-pressed')).toBe('false');

    // Trigger an action error, then re-tap the already-highlighted pill -> clears actionError immediately.
    fireEvent.click(getByRole('button', { name: 'Stop' }));
    await waitFor(() => {
      expect(getByRole('alert').textContent).toContain('Action failed (HTTP 502): boom');
    });
    fireEvent.click(container.querySelector('.cast-pill[data-entity-id="media_player.speaker_c"]') as HTMLButtonElement);
    expect(container.querySelector('.cast-pill[data-entity-id="media_player.speaker_c"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(queryByRole('alert')).toBeNull();
  });

  it('hides unsupported volume controls and disables unsupported transport buttons', () => {
    const fixedVolume: CastDevice = {
      entity_id: 'media_player.chromecast',
      label: 'Living Room TV',
      state: 'playing',
      media_title: 'Movie',
      volume_level: 0.5,
      is_volume_muted: false,
      supported_features: 152499,
    };
    const muteOnly: CastDevice = {
      entity_id: 'media_player.mute_only',
      label: 'Mute Only',
      state: 'paused',
      volume_level: 0.4,
      supported_features: MediaPlayerEntityFeature.VOLUME_MUTE | MediaPlayerEntityFeature.PLAY,
    };
    const sliderOnly: CastDevice = {
      entity_id: 'media_player.slider_only',
      label: 'Slider Only',
      state: 'playing',
      volume_level: 0.7,
      supported_features: MediaPlayerEntityFeature.VOLUME_SET | MediaPlayerEntityFeature.PAUSE,
    };

    seedWidget('cast-1', widgetMeta('cast-control'), makeSnapshot({ devices: [fixedVolume, muteOnly, sliderOnly] }));
    const { container, getByRole, queryByRole } = renderWidget(CastControlWidget, 'cast-1', 'cast-control');

    // Fixed-volume device (152499) hides .cast-volume completely while keeping supported transport enabled
    expect(container.querySelector('.cast-volume')).toBeNull();
    expect(getByRole('button', { name: 'Previous track' }).getAttribute('aria-disabled')).toBe('false');
    expect((getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(false);
    expect(getByRole('button', { name: 'Next track' }).getAttribute('aria-disabled')).toBe('false');
    expect(getByRole('button', { name: 'Stop' }).getAttribute('aria-disabled')).toBe('false');

    // Mute-only device renders only mute button and disables unsupported transport buttons
    fireEvent.click(container.querySelector('.cast-pill[data-entity-id="media_player.mute_only"]') as HTMLButtonElement);
    expect(container.querySelector('.cast-volume')).not.toBeNull();
    expect(queryByRole('button', { name: 'Mute' })).not.toBeNull();
    expect(container.querySelector('.cast-volume-slider')).toBeNull();
    expect(container.querySelector('.cast-volume-unavailable')).toBeNull();
    expect((getByRole('button', { name: 'Play' }) as HTMLButtonElement).disabled).toBe(false);
    expect(getByRole('button', { name: 'Previous track' }).getAttribute('aria-disabled')).toBe('true');
    expect(getByRole('button', { name: 'Next track' }).getAttribute('aria-disabled')).toBe('true');
    expect(getByRole('button', { name: 'Stop' }).getAttribute('aria-disabled')).toBe('true');

    // Slider-only device renders slider + percentage without mute button
    fireEvent.click(container.querySelector('.cast-pill[data-entity-id="media_player.slider_only"]') as HTMLButtonElement);
    expect(container.querySelector('.cast-volume')).not.toBeNull();
    expect(queryByRole('button', { name: 'Mute' })).toBeNull();
    expect(container.querySelector('.cast-volume-slider')).not.toBeNull();
    expect(container.querySelector('.cast-volume-value')?.textContent).toBe('70%');
    expect((getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(false);
    expect(getByRole('button', { name: 'Previous track' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('isolates sibling widgets from cast-control updates and 1Hz progress ticks', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T17:20:00Z'));
    try {
      const siblingCommits = vi.fn();
      const castCommits = vi.fn();

      function SiblingWidget({ id }: { id: string }) {
        const entry = useWidget(id);
        return <div data-testid="sibling">{entry.state}</div>;
      }

      useDisplayStore.setState({
        visibility: { visible: true },
        widgets: {
          'cast-1': {
            meta: widgetMeta('cast-control', {}, [3, 2]),
            state: 'ready',
            data: makeSnapshot(),
            timestamp: '2026-12-22T17:20:00Z',
          },
          'sib-1': {
            meta: widgetMeta('spacer', {}, [2, 2]),
            state: 'ready',
            data: {},
            timestamp: '2026-12-22T17:20:00Z',
          },
        },
      });

      render(
        <div>
          <Profiler id="cast-1" onRender={castCommits}>
            <CastControlWidget id="cast-1" type="cast-control" />
          </Profiler>
          <Profiler id="sib-1" onRender={siblingCommits}>
            <SiblingWidget id="sib-1" />
          </Profiler>
        </div>,
      );

      siblingCommits.mockClear();
      castCommits.mockClear();

      // Burst of store updates strictly on cast-1
      act(() => {
        const prev = useDisplayStore.getState().widgets;
        useDisplayStore.setState({
          widgets: {
            ...prev,
            'cast-1': {
              ...prev['cast-1']!,
              data: makeSnapshot({
                devices: [
                  { ...BASE_DEVICES[0]! },
                  { ...BASE_DEVICES[1]!, media_title: 'Updated Title 1' },
                  { ...BASE_DEVICES[2]! },
                ],
              }),
            },
          },
        });
      });

      // Advance 1Hz playback timer several ticks
      act(() => {
        vi.advanceTimersByTime(4000);
      });

      expect(castCommits.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(siblingCommits).toHaveBeenCalledTimes(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
