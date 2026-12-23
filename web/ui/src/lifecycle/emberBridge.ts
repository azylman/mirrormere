interface EmberBridge {
  setDisplayPolicy?: ((policyJson: string) => void) | undefined;
  getVersionCode?: (() => number) | undefined;
  installOta?: ((apkUrl: string) => void) | undefined;
}

interface EmberOtaManifest {
  version_code?: unknown;
}

const EMBER_OTA_ATTEMPTED_KEY = 'mirrormere.ember_ota.last_attempted_version';
const attemptedOtaVersions = new WeakMap<Window, number>();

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
 * Safe no-op on standard browsers and Wayland kiosks.
 */
export function syncEmberPowerPolicy(doc: Document, win: Window): boolean {
  const rawJson = doc.body.dataset.powerPolicy?.trim();
  if (!rawJson) {
    return false;
  }
  const bridge = getEmberBridge(win);
  if (typeof bridge?.setDisplayPolicy !== 'function') {
    return false;
  }
  try {
    bridge.setDisplayPolicy(rawJson);
    return true;
  } catch (err: unknown) {
    console.warn('[mirrormere] failed to sync EMBER display power policy:', err);
    return false;
  }
}

/**
 * Checks `/ember/latest.json` when `<body data-ember-ota="true">` is set and
 * both `EmberBridge.getVersionCode` and `EmberBridge.installOta` exist.
 * Invokes `installOta` at most once per `version_code` per session to avoid loops.
 */
export async function checkEmberOtaUpdate(
  doc: Document,
  win: Window,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (doc.body.dataset.emberOta !== 'true') {
    return false;
  }
  const bridge = getEmberBridge(win);
  if (typeof bridge?.getVersionCode !== 'function' || typeof bridge.installOta !== 'function') {
    return false;
  }

  let currentVersion: number;
  try {
    currentVersion = bridge.getVersionCode();
  } catch (err: unknown) {
    console.warn('[mirrormere] failed to read EMBER version code:', err);
    return false;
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
  try {
    bridge.installOta(new URL('/ember/ember.apk', win.location.origin).toString());
    return true;
  } catch (err: unknown) {
    console.warn('[mirrormere] failed to trigger EMBER OTA install:', err);
    return false;
  }
}
