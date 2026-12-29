interface EmberBridge {
  setDisplayPolicy?: ((policyJson: string) => void) | undefined;
  getVersionCode?: (() => number) | undefined;
  installOta?: ((apkUrl: string) => void) | undefined;
}

interface EmberOtaManifest {
  version_code?: unknown;
}

interface EmberVersionResponse {
  version_code?: unknown;
}

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

interface NavigatorWithWakeLock {
  wakeLock?: WakeLockLike | undefined;
}

const DEFAULT_BRIDGE_BASE_URL = 'http://127.0.0.1:8766';
const BRIDGE_TIMEOUT_MS = 1500;
const EMBER_OTA_ATTEMPTED_KEY = 'mirrormere.ember_ota.last_attempted_version';
const attemptedOtaVersions = new WeakMap<Window, number>();

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number = BRIDGE_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function getEmberBridge(win: Window): EmberBridge | undefined {
  return (win as unknown as { EmberBridge?: EmberBridge | undefined }).EmberBridge;
}

function getLastAttemptedOtaVersion(win: Window): number | null {
  try {
    const raw = win.sessionStorage.getItem(EMBER_OTA_ATTEMPTED_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage access errors and fall back to in-memory tracking.
  }
  return attemptedOtaVersions.get(win) ?? null;
}

function setLastAttemptedOtaVersion(win: Window, versionCode: number): void {
  attemptedOtaVersions.set(win, versionCode);
  try {
    win.sessionStorage.setItem(EMBER_OTA_ATTEMPTED_KEY, String(versionCode));
  } catch {
    // Ignore storage access errors; in-memory WeakMap still prevents loops.
  }
}

/**
 * Forwards the server-rendered display power policy JSON from
 * `<body data-power-policy="...">` to `window.EmberBridge.setDisplayPolicy`.
 * When `window.EmberBridge` is absent (e.g. Chrome TWA mode), fires a
 * best-effort POST to the loopback HTTP bridge at `127.0.0.1:8766` and
 * silently ignores network errors/timeouts.
 */
export function syncEmberPowerPolicy(
  doc: Document,
  win: Window,
  fetchImpl: typeof fetch = fetch,
  bridgeBaseUrl: string = DEFAULT_BRIDGE_BASE_URL,
): boolean {
  const rawJson = doc.body.dataset.powerPolicy?.trim();
  if (!rawJson) {
    return false;
  }
  const bridge = getEmberBridge(win);
  if (typeof bridge?.setDisplayPolicy === 'function') {
    try {
      bridge.setDisplayPolicy(rawJson);
      return true;
    } catch (err: unknown) {
      console.warn('[mirrormere] failed to sync EMBER display power policy:', err);
      return false;
    }
  }
  void fetchWithTimeout(fetchImpl, `${bridgeBaseUrl}/ember-bridge/display-policy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: rawJson,
  }).catch(() => {
    // Silently ignore unreachable loopback bridge on desktop/Wayland browsers.
  });
  return false;
}

/**
 * Checks `/ember/latest.json` when `<body data-ember-ota="true">` is set.
 * Uses `window.EmberBridge` synchronously when present, or falls back to
 * probing the loopback HTTP bridge at `127.0.0.1:8766` (silent no-op if unreachable).
 * Invokes OTA install at most once per `version_code` per session to avoid loops.
 */
export async function checkEmberOtaUpdate(
  doc: Document,
  win: Window,
  fetchImpl: typeof fetch = fetch,
  bridgeBaseUrl: string = DEFAULT_BRIDGE_BASE_URL,
): Promise<boolean> {
  if (doc.body.dataset.emberOta !== 'true') {
    return false;
  }
  const bridge = getEmberBridge(win);
  const getVersionCode = typeof bridge?.getVersionCode === 'function' ? bridge.getVersionCode.bind(bridge) : null;
  const installOta = typeof bridge?.installOta === 'function' ? bridge.installOta.bind(bridge) : null;
  const useWebViewBridge = getVersionCode !== null && installOta !== null;

  let currentVersion: number;
  if (useWebViewBridge) {
    try {
      currentVersion = getVersionCode();
    } catch (err: unknown) {
      console.warn('[mirrormere] failed to read EMBER version code:', err);
      return false;
    }
  } else {
    try {
      const versionRes = await fetchWithTimeout(fetchImpl, `${bridgeBaseUrl}/ember-bridge/version`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!versionRes.ok) {
        return false;
      }
      const versionBody = (await versionRes.json()) as EmberVersionResponse;
      if (typeof versionBody.version_code !== 'number') {
        return false;
      }
      currentVersion = versionBody.version_code;
    } catch {
      // Silently ignore unreachable loopback bridge on desktop/Wayland browsers.
      return false;
    }
  }
  if (typeof currentVersion !== 'number' || !Number.isFinite(currentVersion)) {
    return false;
  }

  let manifest: EmberOtaManifest;
  try {
    const res = await fetchImpl('/ember/latest.json', { cache: 'no-store' });
    if (!res.ok) {
      return false;
    }
    manifest = (await res.json()) as EmberOtaManifest;
  } catch (err: unknown) {
    console.warn('[mirrormere] failed to fetch EMBER OTA manifest:', err);
    return false;
  }

  const latestVersion = manifest.version_code;
  if (typeof latestVersion !== 'number' || !Number.isFinite(latestVersion) || latestVersion <= currentVersion) {
    return false;
  }

  if (getLastAttemptedOtaVersion(win) === latestVersion) {
    return false;
  }

  setLastAttemptedOtaVersion(win, latestVersion);
  const apkUrl = new URL('/ember/ember.apk', win.location.origin).toString();
  if (useWebViewBridge) {
    try {
      installOta(apkUrl);
      return true;
    } catch (err: unknown) {
      console.warn('[mirrormere] failed to trigger EMBER OTA install:', err);
      return false;
    }
  }

  try {
    const installRes = await fetchWithTimeout(fetchImpl, `${bridgeBaseUrl}/ember-bridge/install-ota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apk_url: apkUrl }),
    });
    return installRes.ok;
  } catch {
    return false;
  }
}

/**
 * Probes the loopback Ember HTTP bridge (`GET /ember-bridge/version`) with a
 * short timeout to detect Chrome TWA mode. Silently returns `false` on
 * desktop browsers and Wayland kiosks.
 */
export async function isEmberHttpBridgeAvailable(
  fetchImpl: typeof fetch = fetch,
  bridgeBaseUrl: string = DEFAULT_BRIDGE_BASE_URL,
): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(fetchImpl, `${bridgeBaseUrl}/ember-bridge/version`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Requests a Screen Wake Lock so Chrome TWA keeps the display awake while visible,
 * and re-acquires it on `visibilitychange` when returning to the foreground.
 * Returns a cleanup function that removes the listener and releases any held lock.
 */
export function acquireScreenWakeLock(doc: Document, nav: Navigator | undefined): () => void {
  const wakeLock = (nav as NavigatorWithWakeLock | undefined)?.wakeLock;
  if (typeof wakeLock?.request !== 'function') {
    return () => {
      // No-op when Wake Lock API is unavailable.
    };
  }

  let disposed = false;
  let sentinel: WakeLockSentinelLike | null = null;

  const requestLock = () => {
    if (disposed || doc.visibilityState !== 'visible') {
      return;
    }
    void wakeLock
      .request('screen')
      .then((acquired) => {
        if (disposed) {
          void acquired.release().catch(() => {
            // Ignore release errors after dispose.
          });
        } else {
          sentinel = acquired;
        }
      })
      .catch(() => {
        // Ignore wake lock rejection (e.g. battery saver or unsupported context).
      });
  };

  const onVisibilityChange = () => {
    if (doc.visibilityState === 'visible') {
      requestLock();
    }
  };

  doc.addEventListener('visibilitychange', onVisibilityChange);
  requestLock();

  return () => {
    disposed = true;
    doc.removeEventListener('visibilitychange', onVisibilityChange);
    const active = sentinel;
    sentinel = null;
    if (active) {
      void active.release().catch(() => {
        // Ignore release errors during cleanup.
      });
    }
  };
}
