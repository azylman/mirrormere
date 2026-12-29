import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startRuntime, type Runtime } from './runtime';
import { FakeEventSource } from './test-utils/fake-event-source';
import { useDisplayStore } from './store';
import { entryAt, itemAt } from './test-utils/lookup';

const initial = useDisplayStore.getState();

describe('startRuntime', () => {
  let runtime: Runtime | null = null;

  beforeEach(() => {
    FakeEventSource.reset();
    useDisplayStore.setState(initial, true);
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    runtime?.dispose();
    runtime = null;
    window.history.replaceState({}, '', '/');
    delete document.body.dataset.node;
    delete document.body.dataset.powerPolicy;
    delete document.body.dataset.emberOta;
    window.sessionStorage.clear();
    delete (window as unknown as { EmberBridge?: unknown }).EmberBridge;
    vi.restoreAllMocks();
  });

  it('opens exactly one EventSource, even when called twice', () => {
    runtime = startRuntime({ createEventSource: (url) => new FakeEventSource(url) });
    const again = startRuntime({ createEventSource: (url) => new FakeEventSource(url) });

    expect(again).toBe(runtime);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(itemAt(FakeEventSource.instances, 0).url).toBe('api/events');
  });

  it('appends the active display node query param to the default EventSource URL', () => {
    window.history.replaceState({}, '', '/display?node=apolosign');
    runtime = startRuntime({ createEventSource: (url) => new FakeEventSource(url) });
    expect(itemAt(FakeEventSource.instances, 0).url).toBe('api/events?node=apolosign');
  });

  it('marks the connection as connected on open and fills the store from the hydration batch', () => {
    runtime = startRuntime({ createEventSource: (url) => new FakeEventSource(url) });
    const source = itemAt(FakeEventSource.instances, 0);

    act(() => {
      source.open();
      source.message('header.update', { timestamp: 't', timezone: 'America/New_York' }, 'evt_1');
      source.message('widget.update', { widget_id: 'w1', timestamp: 't', state: 'healthy', data: { a: 1 } }, 'evt_2');
      source.message('theme.update', { theme: 'night' }, 'evt_3');
    });

    const state = useDisplayStore.getState();
    expect(state.system.connection).toBe('connected');
    expect(state.header.timezone).toBe('America/New_York');
    expect(entryAt(state.widgets, 'w1').data).toEqual({ a: 1 });
    expect(state.theme.theme).toBe('night');
  });

  it('reloads the page when the server boot_id changes', () => {
    const reload = vi.fn();
    runtime = startRuntime({ createEventSource: (url) => new FakeEventSource(url), reload });
    const source = itemAt(FakeEventSource.instances, 0);
    const status = (boot_id: string) => { source.message('system.status', { online: true, time: 't', config_status: 'ok', config_error: null, boot_id }); };

    status('a');
    expect(reload).not.toHaveBeenCalled();
    status('b');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('syncs data-power-policy to EmberBridge on start', () => {
    const policy = '{"mode":"dim","dim_brightness":0.15}';
    document.body.dataset.powerPolicy = policy;
    const setDisplayPolicy = vi.fn();
    (window as unknown as { EmberBridge?: { setDisplayPolicy: (raw: string) => void } }).EmberBridge = {
      setDisplayPolicy,
    };

    runtime = startRuntime({ createEventSource: (url) => new FakeEventSource(url) });
    expect(setDisplayPolicy).toHaveBeenCalledWith(policy);
  });

  it('triggers EMBER OTA check on start when enabled', async () => {
    document.body.dataset.emberOta = 'true';
    const installOta = vi.fn();
    (window as unknown as { EmberBridge?: { getVersionCode: () => number; installOta: (u: string) => void } }).EmberBridge = {
      getVersionCode: () => 3,
      installOta,
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/ember/latest.json') {
        return { ok: true, json: async () => ({ version_code: 4 }) } as unknown as Response;
      }
      return { ok: true, json: async () => ({ screens: [] }) } as unknown as Response;
    });

    runtime = startRuntime({ createEventSource: (url) => new FakeEventSource(url) });
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchSpy).toHaveBeenCalledWith('/ember/latest.json', { cache: 'no-store' });
    expect(installOta).toHaveBeenCalledWith(new URL('/ember/ember.apk', window.location.origin).toString());
  });

  it('acquires Screen Wake Lock on start only when Ember HTTP bridge responds and releases it on dispose', async () => {
    const release = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const request = vi.fn().mockResolvedValue({ release });
    const originalWakeLock = (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === 'http://127.0.0.1:8766/ember-bridge/version') {
        return { ok: true, json: async () => ({ version_code: 10 }) } as unknown as Response;
      }
      return { ok: true, json: async () => ({ screens: [] }) } as unknown as Response;
    });

    try {
      runtime = startRuntime({ createEventSource: (url) => new FakeEventSource(url) });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(request).toHaveBeenCalledWith('screen');

      const rt = runtime;
      rt.dispose();
      runtime = null;
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      if (originalWakeLock === undefined) {
        delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
      } else {
        Object.defineProperty(navigator, 'wakeLock', {
          configurable: true,
          value: originalWakeLock,
        });
      }
    }
  });

  it('does not acquire Screen Wake Lock when Ember HTTP bridge is unreachable', async () => {
    const request = vi.fn();
    const originalWakeLock = (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));

    try {
      runtime = startRuntime({ createEventSource: (url) => new FakeEventSource(url) });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(request).not.toHaveBeenCalled();
    } finally {
      if (originalWakeLock === undefined) {
        delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
      } else {
        Object.defineProperty(navigator, 'wakeLock', {
          configurable: true,
          value: originalWakeLock,
        });
      }
    }
  });

  it('dispose closes the stream and stops store updates', () => {
    runtime = startRuntime({ createEventSource: (url) => new FakeEventSource(url) });
    const source = itemAt(FakeEventSource.instances, 0);
    const rt = runtime;
    rt.dispose();
    runtime = null;

    expect(source.closed).toBe(true);
    source.message('theme.update', { theme: 'night' });
    expect(useDisplayStore.getState().theme.theme).toBe('day');
  });
});
