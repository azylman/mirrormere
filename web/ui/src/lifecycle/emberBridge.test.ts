import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkEmberOtaUpdate, syncEmberPowerPolicy } from './emberBridge';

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

  it('is a no-op when window.EmberBridge or setDisplayPolicy is missing', () => {
    document.body.dataset.powerPolicy = '{"mode":"dim"}';

    expect(syncEmberPowerPolicy(document, window)).toBe(false);
    setBridge({});
    expect(syncEmberPowerPolicy(document, window)).toBe(false);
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

  it('is a no-op when EmberBridge OTA methods are missing', async () => {
    document.body.dataset.emberOta = 'true';
    const fetchMock = vi.fn<typeof fetch>();

    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    setBridge({ getVersionCode: () => 1 });
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    setBridge({ installOta: vi.fn() });
    expect(await checkEmberOtaUpdate(document, window, fetchMock)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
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
