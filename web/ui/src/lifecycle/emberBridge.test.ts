import { afterEach, describe, expect, it, vi } from 'vitest';
import { acquireScreenWakeLock, checkEmberOtaUpdate, syncEmberPowerPolicy } from './emberBridge';

function clearBridge(): void {
  delete (window as unknown as { EmberBridge?: unknown }).EmberBridge;
}

function setBridge(bridge: unknown): void {
  (window as unknown as { EmberBridge?: unknown }).EmberBridge = bridge;
}

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    json: async () => body,
  } as unknown as Response;
}

describe('syncEmberPowerPolicy', () => {
  afterEach(() => {
    delete document.body.dataset.powerPolicy;
    clearBridge();
  });

  it('forwards data-power-policy JSON to window.EmberBridge.setDisplayPolicy', () => {
    const policy = '{"mode":"dim","dim_brightness":0.15,"overlay_opacity":0}';
    document.body.dataset.powerPolicy = policy;
    const setDisplayPolicy = vi.fn();
    setBridge({ setDisplayPolicy });

    expect(syncEmberPowerPolicy(document, window)).toBe(true);
    expect(setDisplayPolicy).toHaveBeenCalledTimes(1);
    expect(setDisplayPolicy).toHaveBeenCalledWith(policy);
  });

  it('trims whitespace around data-power-policy before forwarding', () => {
    document.body.dataset.powerPolicy = '  {"mode":"none"}  ';
    const setDisplayPolicy = vi.fn();
    setBridge({ setDisplayPolicy });

    expect(syncEmberPowerPolicy(document, window)).toBe(true);
    expect(setDisplayPolicy).toHaveBeenCalledWith('{"mode":"none"}');
  });

  it('is a no-op when data-power-policy is absent or blank', () => {
    const setDisplayPolicy = vi.fn();
    setBridge({ setDisplayPolicy });

    expect(syncEmberPowerPolicy(document, window)).toBe(false);
    document.body.dataset.powerPolicy = '   ';
    expect(syncEmberPowerPolicy(document, window)).toBe(false);
    expect(setDisplayPolicy).not.toHaveBeenCalled();
  });

  it('falls back to loopback HTTP POST when window.EmberBridge is missing', async () => {
    const policy = '{"mode":"dim","dim_brightness":0.15}';
    document.body.dataset.powerPolicy = policy;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: true }));

    expect(syncEmberPowerPolicy(document, window, fetchMock, 'http://127.0.0.1:8766')).toBe(false);
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8766/ember-bridge/display-policy',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: policy,
      }),
    );
  });

  it('silently ignores unreachable loopback HTTP bridge without console spam', async () => {
    document.body.dataset.powerPolicy = '{"mode":"dim"}';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error('ECONNREFUSED'));

    expect(syncEmberPowerPolicy(document, window, fetchMock)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warn).not.toHaveBeenCalled();
  });

  it('falls back to loopback HTTP POST when EmberBridge.setDisplayPolicy is missing', async () => {
    const policy = '{"mode":"dim"}';
    document.body.dataset.powerPolicy = policy;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: true }));
    setBridge({});

    expect(syncEmberPowerPolicy(document, window, fetchMock, 'http://127.0.0.1:8766')).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8766/ember-bridge/display-policy',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: policy,
      }),
    );
  });

  it('swallows and logs bridge errors without throwing', () => {
    document.body.dataset.powerPolicy = '{"mode":"dim"}';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setBridge({
      setDisplayPolicy: () => {
        throw new Error('bridge unavailable');
      },
    });

    expect(syncEmberPowerPolicy(document, window)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('checkEmberOtaUpdate', () => {
  afterEach(() => {
    delete document.body.dataset.emberOta;
    window.sessionStorage.clear();
    clearBridge();
    vi.restoreAllMocks();
  });

  it('is a no-op when data-ember-ota is absent or not true', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    setBridge({ getVersionCode: () => 1, installOta: vi.fn() });

    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    document.body.dataset.emberOta = 'false';
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('silently returns false when EmberBridge is missing and loopback bridge is unreachable', async () => {
    document.body.dataset.emberOta = 'true';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error('ECONNREFUSED'));

    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('falls back to loopback HTTP bridge for OTA version probe and install with dedup', async () => {
    document.body.dataset.emberOta = 'true';
    const expectedApkUrl = new URL('/ember/ember.apk', window.location.origin).toString();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url === 'http://127.0.0.1:8766/ember-bridge/version') {
        return jsonResponse({ version_code: 10, version_name: '1.0.0' });
      }
      if (url === '/ember/latest.json') {
        return jsonResponse({ version_code: 15, version_name: '1.5.0' });
      }
      if (url === 'http://127.0.0.1:8766/ember-bridge/install-ota') {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({}, false);
    });

    expect(await checkEmberOtaUpdate(document, window, fetchMock, 'http://127.0.0.1:8766')).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8766/ember-bridge/install-ota',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apk_url: expectedApkUrl }),
      }),
    );

    // Repeating for the same version_code does not re-POST install-ota.
    const callCountAfterFirst = fetchMock.mock.calls.length;
    expect(await checkEmberOtaUpdate(document, window, fetchMock, 'http://127.0.0.1:8766')).toBe(false);
    expect(fetchMock.mock.calls.slice(callCountAfterFirst).map((c) => String(c[0]))).not.toContain(
      'http://127.0.0.1:8766/ember-bridge/install-ota',
    );
  });

  it('triggers installOta once per version_code when manifest is newer', async () => {
    document.body.dataset.emberOta = 'true';
    const installOta = vi.fn();
    setBridge({ getVersionCode: () => 10, installOta });
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResponse({ version_code: 12, version_name: '1.2.0', sha256: 'abc', apk_url: '/ember/ember.apk' }),
    );

    const expectedApkUrl = new URL('/ember/ember.apk', window.location.origin).toString();
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith('/ember/latest.json', { cache: 'no-store' });
    expect(installOta).toHaveBeenCalledTimes(1);
    expect(installOta).toHaveBeenCalledWith(expectedApkUrl);

    // Repeating for the same version_code does not re-trigger installOta.
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(installOta).toHaveBeenCalledTimes(1);
  });

  it('skips installOta when installed version is current or newer', async () => {
    document.body.dataset.emberOta = 'true';
    const installOta = vi.fn();
    setBridge({ getVersionCode: () => 20, installOta });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ version_code: 20 }))
      .mockResolvedValueOnce(jsonResponse({ version_code: 19 }));

    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(installOta).not.toHaveBeenCalled();
  });

  it('returns false on non-ok fetch, invalid manifest, or fetch rejection', async () => {
    document.body.dataset.emberOta = 'true';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const installOta = vi.fn();
    setBridge({ getVersionCode: () => 1, installOta });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}, false))
      .mockResolvedValueOnce(jsonResponse({ version_code: 'bad' }))
      .mockRejectedValueOnce(new Error('network down'));

    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(installOta).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('handles getVersionCode and installOta errors gracefully', async () => {
    document.body.dataset.emberOta = 'true';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ version_code: 99 }));

    setBridge({
      getVersionCode: () => {
        throw new Error('bridge error');
      },
      installOta: vi.fn(),
    });
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);

    setBridge({
      getVersionCode: () => Number.NaN,
      installOta: vi.fn(),
    });
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);

    setBridge({
      getVersionCode: () => 1,
      installOta: () => {
        throw new Error('install rejected');
      },
    });
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('falls back to in-memory dedup when sessionStorage throws', async () => {
    document.body.dataset.emberOta = 'true';
    const installOta = vi.fn();
    setBridge({ getVersionCode: () => 1, installOta });
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResponse({ version_code: 205 }),
    );
    const fakeWin = {
      location: window.location,
      EmberBridge: { getVersionCode: () => 1, installOta },
      get sessionStorage(): Storage {
        throw new Error('storage blocked');
      },
    } as unknown as Window;

    expect(await checkEmberOtaUpdate(document, fakeWin, fetchMock)).toBe(true);
    expect(await checkEmberOtaUpdate(document, fakeWin, fetchMock)).toBe(false);
    expect(installOta).toHaveBeenCalledTimes(1);
  });
});

describe('acquireScreenWakeLock', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is a safe no-op when wakeLock API is unavailable', () => {
    const cleanup = acquireScreenWakeLock(document, {} as Navigator);
    expect(() => {
      cleanup();
    }).not.toThrow();
  });

  it('acquires wake lock when visible, re-acquires on visibilitychange, and releases on cleanup', async () => {
    const release = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const request = vi.fn<(type: 'screen') => Promise<{ release: () => Promise<void> }>>().mockResolvedValue({
      release,
    });
    const fakeNav = { wakeLock: { request } } as unknown as Navigator;

    let visibilityState: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });

    const cleanup = acquireScreenWakeLock(document, fakeNav);
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('screen');

    visibilityState = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);

    visibilityState = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(2);

    cleanup();
    expect(release).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(2);
  });
});
