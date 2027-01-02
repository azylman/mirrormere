import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDisplayStore } from '../store';
import { HeaderVideoButton } from './HeaderVideoButton';
import { SystemStatusDot } from './StatusDot';
import { WeatherPill } from './WeatherPill';

describe('WeatherPill component', () => {
  beforeEach(() => {
    useDisplayStore.setState({
      header: { timestamp: null, timezone: 'UTC', weather: null },
    });
  });

  it('renders fallback markup when weather data is null', () => {
    const { container } = render(<WeatherPill />);
    expect(container.querySelector('#weather-temp')?.textContent).toBe('--°');
    expect(container.querySelector('#weather-location')).toBeNull();
    expect(container.querySelector('#weather-desc')?.textContent).toBe('Sunny & Mild');
    expect(container.querySelector('#weather-condition [data-slot="mask-icon"]')).not.toBeNull();
    expect(container.querySelector('#weather-condition')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('renders weather details from header store', () => {
    useDisplayStore.setState({
      header: {
        timestamp: '2026-10-31T12:00:00Z',
        timezone: 'America/Los_Angeles',
        weather: {
          temperature: 68.4,
          units: '°F',
          icon: 'weather-sunny',
          condition: 'Sunny',
          location: 'Alpha City',
        },
      },
    });

    const { container } = render(<WeatherPill />);
    expect(container.querySelector('#weather-temp')?.textContent).toBe('68°F');
    expect(container.querySelector('#weather-location')).toBeNull();
    expect(container.querySelector('#weather-desc')?.textContent).toBe('Sunny & Mild');
    const icon = container.querySelector<HTMLElement>('.mm-icon-weather-sunny');
    expect(icon).not.toBeNull();
    expect(icon?.style.width).toBe('26px');
    expect(icon?.style.height).toBe('26px');
  });

  it('renders night weather condition with declarative SVG icon', () => {
    useDisplayStore.setState({
      header: {
        timestamp: '2026-10-31T12:00:00Z',
        timezone: 'America/Los_Angeles',
        weather: {
          temperature: 55,
          units: '°F',
          icon: 'weather-clear-night',
          condition: 'Clear Night',
          location: 'Oakland',
        },
      },
    });

    const { container } = render(<WeatherPill />);
    expect(container.querySelector('#weather-temp')?.textContent).toBe('55°F');
    expect(container.querySelector('#weather-desc')?.textContent).toBe('Clear');
    const icon = container.querySelector('.mm-icon-weather-clear-night');
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute('data-slot')).toBe('mask-icon');
  });

  const weatherDescTests = [
    {
      name: 'custom description wins over condition',
      weather: { temperature: 60, description: 'Custom Breezy Fog', icon: 'weather-fog', condition: 'Foggy' },
      wantTemp: '60°', wantDesc: 'Custom Breezy Fog', wantIconClass: 'mm-icon-weather-fog', wantTitle: 'weather-fog',
    },
    {
      name: 'condition token maps directly',
      weather: { temperature: 40, condition: 'weather-snowy-rainy' },
      wantTemp: '40°', wantDesc: 'Rain & Snow', wantIconClass: 'mm-icon-weather-snowy-rainy', wantTitle: 'weather-snowy-rainy',
    },
    {
      name: 'unknown night icon falls back to clear-night and raw condition',
      weather: { temperature: 50, icon: 'stormy-night-unknown', condition: 'Wild Storm At Night' },
      wantTemp: '50°', wantDesc: 'Wild Storm At Night', wantIconClass: 'mm-icon-weather-clear-night', wantTitle: 'stormy-night-unknown',
    },
    {
      name: 'unknown day icon falls back to partly-cloudy and Clear Sky',
      weather: { temperature: 70, icon: 'unknown-alien-weather' },
      wantTemp: '70°', wantDesc: 'Clear Sky', wantIconClass: 'mm-icon-weather-partly-cloudy', wantTitle: 'unknown-alien-weather',
    },
    {
      name: 'unmapped icon uses mapped condition and units',
      weather: { temperature: 68, units: 'C', icon: 'custom-unmapped', condition: 'weather-rainy' },
      wantTemp: '68°C', wantDesc: 'Light Rain', wantIconClass: 'mm-icon-weather-partly-cloudy', wantTitle: 'custom-unmapped',
    },
    {
      name: 'mapped icon wins over custom condition text',
      weather: { temperature: 62, icon: 'weather-cloudy', condition: 'Dense Overcast Pea Soup' },
      wantTemp: '62°', wantDesc: 'Overcast', wantIconClass: 'mm-icon-weather-cloudy', wantTitle: 'weather-cloudy',
    },
    {
      name: 'unmapped night condition reads Clear',
      weather: { temperature: 48, condition: 'night-chill-unmapped' },
      wantTemp: '48°', wantDesc: 'Clear', wantIconClass: 'mm-icon-weather-clear-night', wantTitle: 'night-chill-unmapped',
    },
    {
      name: 'empty condition and icon omit the title',
      weather: { temperature: 65 },
      wantTemp: '65°', wantDesc: 'Clear Sky', wantIconClass: 'mm-icon-weather-partly-cloudy', wantTitle: null,
    },
  ];

  for (const tc of weatherDescTests) {
    it(`resolves weather description and icon: ${tc.name}`, () => {
      useDisplayStore.setState({ header: { timestamp: '2026-10-31T12:00:00Z', timezone: 'America/Los_Angeles', weather: tc.weather } });
      const { container, rerender } = render(<WeatherPill />);
      // A second render with unchanged state exercises the compiler memo cache.
      rerender(<WeatherPill />);
      expect(container.querySelector('#weather-temp')?.textContent).toBe(tc.wantTemp);
      expect(container.querySelector('#weather-desc')?.textContent).toBe(tc.wantDesc);
      expect(container.querySelector(`.${tc.wantIconClass}`)).not.toBeNull();
      expect(container.querySelector('#weather-condition')?.getAttribute('title')).toBe(tc.wantTitle);
    });
  }
});

describe('SystemStatusDot component', () => {
  beforeEach(() => {
    useDisplayStore.setState({
      system: {
        connection: 'connected',
        online: true,
        serverTime: null,
        configStatus: 'ok',
        configError: null,
        providers: {},
        bootId: null,
      },
    });
  });

  it('hides jewel when system is healthy', () => {
    const { container } = render(<SystemStatusDot />);
    const headerStatus = container.querySelector('#header-status') as HTMLDivElement;
    expect(headerStatus.classList.contains('hidden')).toBe(true);

    const dot = container.querySelector('#system-status-dot');
    expect(dot?.classList.contains('status-ok')).toBe(true);
    expect(dot?.getAttribute('title')).toBe('System Status: Healthy');
  });

  it('displays degraded status when configStatus is error', () => {
    useDisplayStore.setState({
      system: {
        connection: 'connected',
        online: true,
        serverTime: null,
        configStatus: 'error',
        configError: 'Parse failed',
        providers: {},
        bootId: null,
      },
    });

    const { container } = render(<SystemStatusDot />);
    const headerStatus = container.querySelector('#header-status') as HTMLDivElement;
    expect(headerStatus.classList.contains('hidden')).toBe(false);
    expect(headerStatus.getAttribute('role')).toBe('status');
    expect(headerStatus.getAttribute('aria-label')).toBe('Configuration Degraded: Parse failed');

    const dot = container.querySelector('#system-status-dot');
    expect(dot?.classList.contains('status-degraded')).toBe(true);
    expect(dot?.getAttribute('title')).toBe('Configuration Degraded: Parse failed');
  });

  it('displays error status when offline', () => {
    useDisplayStore.setState({
      system: {
        connection: 'disconnected',
        online: false,
        serverTime: null,
        configStatus: 'ok',
        configError: null,
        providers: {},
        bootId: null,
      },
    });

    const { container } = render(<SystemStatusDot />);
    const headerStatus = container.querySelector('#header-status') as HTMLDivElement;
    expect(headerStatus.classList.contains('hidden')).toBe(false);
    expect(headerStatus.getAttribute('role')).toBe('status');
    expect(headerStatus.getAttribute('aria-label')).toBe('System Status: Offline');

    const dot = container.querySelector('#system-status-dot');
    expect(dot?.classList.contains('status-error')).toBe(true);
    expect(dot?.getAttribute('title')).toBe('System Status: Offline');
  });
});

describe('HeaderVideoButton component', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.dataset.headerVideo = 'true';
    document.body.dataset.streamId = 'test-stream';
    document.body.dataset.streamUrl = 'https://stream.local/live';
    document.body.dataset.controlUrl = 'https://control.local/wake';
    document.body.dataset.type = 'webrtc';
  });

  afterEach(() => {
    delete document.body.dataset.headerVideo;
    delete document.body.dataset.streamId;
    delete document.body.dataset.streamUrl;
    delete document.body.dataset.controlUrl;
    delete document.body.dataset.remoteUrl;
    delete document.body.dataset.type;
    delete (window as unknown as { MIRRORMERE_REMOTE_URL?: string }).MIRRORMERE_REMOTE_URL;
  });

  it('renders null when headerVideo dataset is not true', () => {
    delete document.body.dataset.headerVideo;
    const { container } = render(<HeaderVideoButton />);
    expect(container.firstChild).toBeNull();
  });

  it('triggers video wake and api/video/trigger on tap', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });

    const { container } = render(<HeaderVideoButton fetchFn={fetchMock as unknown as typeof fetch} />);
    const btn = container.querySelector('#header-video-btn') as HTMLButtonElement;
    expect(btn).not.toBeNull();

    await act(async () => {
      fireEvent.click(btn);
    });

    expect(fetchMock).toHaveBeenCalledWith('https://control.local/wake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'test-stream', action: 'wake' }),
    });

    expect(fetchMock).toHaveBeenCalledWith('api/video/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'test-stream',
        stream_url: 'https://stream.local/live',
        type: 'webrtc',
        priority: 'persistent',
        controllable: true,
        control_url: 'https://control.local/wake',
      }),
    });

    expect(btn.classList.contains('loading')).toBe(true);
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(btn.getAttribute('data-loading')).toBe('true');
    expect(btn.querySelector('svg.animate-spin')).not.toBeNull();

    // Switch video state to active video: loading state clears
    act(() => {
      useDisplayStore.setState({
        video: {
          mode: 'video',
          primary: {
            id: 'test-stream',
            stream_url: 'https://stream.local/live',
            type: 'webrtc',
            priority: 'persistent',
            controllable: true,
          },
          pip: null,
        },
      });
    });

    expect(btn.classList.contains('loading')).toBe(false);
    expect(btn.getAttribute('aria-busy')).toBeNull();
    expect(btn.getAttribute('data-loading')).toBeNull();
  });

  it('applies error class when fetch rejects and clears after 1500ms', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('Network error'));

    const { container } = render(<HeaderVideoButton fetchFn={fetchMock as unknown as typeof fetch} />);
    const btn = container.querySelector('#header-video-btn') as HTMLButtonElement;
    expect(btn.getAttribute('aria-label')).toBe('Open Fullscreen Video');

    await act(async () => {
      fireEvent.click(btn);
    });

    expect(btn.classList.contains('error')).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    expect(btn.classList.contains('error')).toBe(false);
  });

  it('debounces multiple clicks within 350ms and cancels when drag distance exceeds 15px', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });

    const { container } = render(<HeaderVideoButton fetchFn={fetchMock as unknown as typeof fetch} />);
    const btn = container.querySelector('#header-video-btn') as HTMLButtonElement;

    // First click triggers fetch
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2); // wake + trigger

    // Immediate second click within 350ms ignored
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Advance 400ms past debounce window and clear loading
    act(() => {
      vi.advanceTimersByTime(4000); // clears loading via safety timer
    });
    expect(btn.classList.contains('loading')).toBe(false);

    // Drag gesture with movement >= 15px is canceled
    fireEvent.pointerDown(btn, { clientX: 10, clientY: 10 });
    await act(async () => {
      fireEvent.pointerUp(btn, { clientX: 30, clientY: 10 });
    });
    expect(fetchMock).toHaveBeenCalledTimes(2); // no new fetch calls

    // Non-primary mouse button pointerUp is ignored
    fireEvent.pointerDown(btn, { clientX: 10, clientY: 10, pointerType: 'mouse', button: 2 });
    await act(async () => {
      fireEvent.pointerUp(btn, { clientX: 10, clientY: 10, pointerType: 'mouse', button: 2 });
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('handles non-ok HTTP response by setting error state and clearing loading', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { container } = render(<HeaderVideoButton fetchFn={fetchMock as unknown as typeof fetch} />);
    const btn = container.querySelector('#header-video-btn') as HTMLButtonElement;

    await act(async () => {
      fireEvent.click(btn);
    });

    expect(btn.classList.contains('error')).toBe(true);
    expect(btn.classList.contains('loading')).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(
      '[MirrormereDisplay] Header video trigger failed:',
      expect.any(Error),
    );

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(btn.classList.contains('error')).toBe(false);
  });

  it('shows HUD instead of triggering fetch when video is already active', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const showHUDSpy = vi.fn();

    useDisplayStore.setState({
      video: { mode: 'video', primary: { id: 'chromecast', stream_url: 'http://cast/stream', type: 'webrtc' }, pip: null },
    });
    (window as unknown as { videoHUD?: { showHUD: () => void } }).videoHUD = { showHUD: showHUDSpy };

    const { container } = render(<HeaderVideoButton fetchFn={fetchMock as unknown as typeof fetch} />);
    const btn = container.querySelector('#header-video-btn') as HTMLButtonElement;
    expect(btn.getAttribute('aria-label')).toBe('Show Video Controls');

    await act(async () => {
      fireEvent.click(btn);
    });

    expect(showHUDSpy).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();

    delete (window as unknown as { videoHUD?: unknown }).videoHUD;
    useDisplayStore.setState({ video: { mode: 'widgets', primary: null, pip: null } });
  });

  it('exercises props fallback, wake rejection, and small drag triggering', async () => {
    delete document.body.dataset.headerVideo;
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === 'https://custom.local/wake') {
        return Promise.reject(new Error('Wake offline'));
      }
      return Promise.resolve({ ok: true, status: 200 });
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Direct props override dataset
    const { container, unmount } = render(
      <HeaderVideoButton
        enabled={true}
        streamId="prop-stream"
        streamUrl="https://stream.local/prop"
        controlUrl="https://custom.local/wake"
        type="hls"
        priority="transient"
        controllable={false}
        fetchFn={fetchMock as unknown as typeof fetch}
      />,
    );
    const btn = container.querySelector('#header-video-btn') as HTMLButtonElement;
    expect(btn.getAttribute('data-stream-id')).toBe('prop-stream');
    expect(btn.getAttribute('data-type')).toBe('hls');

    // Pointer gesture with small distance < 15px triggers video
    fireEvent.pointerDown(btn, { clientX: 10, clientY: 10 });
    await act(async () => {
      fireEvent.pointerUp(btn, { clientX: 14, clientY: 12 });
    });

    expect(fetchMock).toHaveBeenCalledWith('https://custom.local/wake', expect.any(Object));
    expect(fetchMock).toHaveBeenCalledWith('api/video/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'prop-stream',
        stream_url: 'https://stream.local/prop',
        type: 'hls',
        priority: 'transient',
        controllable: false,
        control_url: 'https://custom.local/wake',
      }),
    });
    expect(warnSpy).toHaveBeenCalledWith(
      '[MirrormereDisplay] Header video wake failed:',
      expect.any(Error),
    );

    // Unmount clears safety timer
    unmount();
  });

  it('handles trigger without controlUrl and respects explicit enabled=false', async () => {
    delete document.body.dataset.controlUrl;
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });

    const { container } = render(
      <HeaderVideoButton
        enabled={false}
        fetchFn={fetchMock as unknown as typeof fetch}
      />,
    );
    expect(container.firstChild).toBeNull();

    const { container: enabledContainer } = render(
      <HeaderVideoButton
        enabled={true}
        controlUrl=""
        fetchFn={fetchMock as unknown as typeof fetch}
      />,
    );
    const btn = enabledContainer.querySelector('#header-video-btn') as HTMLButtonElement;
    expect(btn).not.toBeNull();

    await act(async () => {
      fireEvent.click(btn);
    });

    // Only api/video/trigger called since controlUrl is empty
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('api/video/trigger', expect.any(Object));
  });

  it('dispatches non-blocking remote wakeup pulse when remoteUrl is configured', async () => {
    document.body.dataset.remoteUrl = 'http://remote.local:21981/';
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/key')) {
        return Promise.resolve({ ok: true, status: 200 });
      }
      return Promise.resolve({ ok: true, status: 200 });
    });

    const { container } = render(
      <HeaderVideoButton
        fetchFn={fetchMock as unknown as typeof fetch}
      />,
    );
    const btn = container.querySelector('#header-video-btn') as HTMLButtonElement;
    expect(btn.getAttribute('data-remote-url')).toBe('http://remote.local:21981');

    await act(async () => {
      fireEvent.click(btn);
    });

    expect(fetchMock).toHaveBeenCalledWith('http://remote.local:21981/key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'wakeup' }),
    });
  });

  it('logs warning when remote wakeup pulse fails without failing video trigger', async () => {
    (window as unknown as { MIRRORMERE_REMOTE_URL?: string }).MIRRORMERE_REMOTE_URL = 'http://kiosk-remote:8080';
    useDisplayStore.setState({
      video: { mode: 'widgets', primary: null, pip: null },
    });
    let triggerResolve: (val: { ok: boolean; status: number }) => void;
    const triggerPromise = new Promise<{ ok: boolean; status: number }>((resolve) => {
      triggerResolve = resolve;
    });

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/key')) {
        return Promise.reject(new Error('Remote offline'));
      }
      if (url === 'api/video/trigger') {
        return triggerPromise;
      }
      return Promise.resolve({ ok: true, status: 200 });
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { container } = render(
      <HeaderVideoButton
        fetchFn={fetchMock as unknown as typeof fetch}
      />,
    );
    const btn = container.querySelector('#header-video-btn') as HTMLButtonElement;
    expect(btn.getAttribute('data-remote-url')).toBe('http://kiosk-remote:8080');

    await act(async () => {
      fireEvent.click(btn);
    });

    expect(fetchMock).toHaveBeenCalledWith('http://kiosk-remote:8080/key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'wakeup' }),
    });
    expect(fetchMock).toHaveBeenCalledWith('api/video/trigger', expect.any(Object));
    expect(warnSpy).toHaveBeenCalledWith(
      '[MirrormereDisplay] Header video remote wake failed:',
      expect.any(Error),
    );
    expect(btn.classList.contains('loading')).toBe(true);
    expect(btn.classList.contains('error')).toBe(false);

    await act(async () => {
      triggerResolve!({ ok: true, status: 200 });
    });
  });
});
