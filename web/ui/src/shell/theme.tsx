import { useEffect, useState } from 'react';
import { useDisplayStore } from '../store/index';

export const STORAGE_KEY_THEME_OVERRIDE = 'mirrormere_theme_override';

export type ThemeMode = 'day' | 'night';

export function normalizeTheme(val: string | null | undefined): ThemeMode {
  return val === 'night' ? 'night' : 'day';
}

export function getStoredThemeOverride(storage?: Pick<Storage, 'getItem'> | null): ThemeMode | null {
  try {
    const s = storage !== undefined ? storage : (typeof window !== 'undefined' ? window.localStorage : null);
    if (s) {
      const val = s.getItem(STORAGE_KEY_THEME_OVERRIDE);
      if (val === 'day' || val === 'night') return val;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

export function setStoredThemeOverride(
  val: ThemeMode | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null
): void {
  try {
    const s = storage !== undefined ? storage : (typeof window !== 'undefined' ? window.localStorage : null);
    if (s) {
      if (val === 'day' || val === 'night') {
        s.setItem(STORAGE_KEY_THEME_OVERRIDE, val);
      } else {
        s.removeItem(STORAGE_KEY_THEME_OVERRIDE);
      }
    }
  } catch {
    // ignore storage access errors
  }
}

export function resolveEffectiveTheme(serverTheme: string | null | undefined, override: ThemeMode | null): ThemeMode {
  if (override === 'day' || override === 'night') {
    return override;
  }
  return normalizeTheme(serverTheme);
}

export function applyThemeToDOM(activeTheme: ThemeMode, doc?: Document): void {
  const d = doc !== undefined ? doc : (typeof document !== 'undefined' ? document : undefined);
  if (!d) return;
  const normalized = normalizeTheme(activeTheme);
  const isNight = normalized === 'night';
  const resolvedTheme = isNight ? 'dark' : 'light';
  const root = d.documentElement;
  if (root.dataset.theme !== resolvedTheme) {
    root.dataset.theme = resolvedTheme;
  }
  if (root.style.colorScheme !== resolvedTheme) {
    root.style.colorScheme = resolvedTheme;
  }
  const addClass = resolvedTheme;
  const removeClass = isNight ? 'light' : 'dark';
  const hasAdd = root.classList.contains(addClass);
  const hasRemove = root.classList.contains(removeClass);
  if (hasRemove && !hasAdd) {
    root.classList.replace(removeClass, addClass);
  } else {
    if (hasRemove) root.classList.remove(removeClass);
    if (!hasAdd) root.classList.add(addClass);
  }
  // Keep data-theme solely on <html> (:root) to avoid redundant ancestor style invalidation.
  // Clear any SSR body[data-theme] or legacy #mirrormere-app[data-theme] once so stale
  // theme rules cannot match across day/night switches.
  if ('theme' in d.body.dataset) {
    delete d.body.dataset.theme;
  }
  const appEl = d.getElementById('mirrormere-app');
  if (appEl?.dataset && 'theme' in appEl.dataset) {
    delete appEl.dataset.theme;
  }
  const token = isNight ? '--ae-dark-canvas' : '--ae-light-canvas';
  const nextColor = d.defaultView?.getComputedStyle(root).getPropertyValue(token).trim() ?? '';
  if (nextColor) {
    let metaTheme = d.querySelector('meta[name="theme-color"]');
    if (!metaTheme) {
      metaTheme = d.createElement('meta');
      metaTheme.setAttribute('name', 'theme-color');
      d.head.appendChild(metaTheme);
    }
    if (metaTheme.getAttribute('content') !== nextColor) {
      metaTheme.setAttribute('content', nextColor);
    }
  }
}

export interface UseThemeResult {
  activeTheme: ThemeMode;
  serverTheme: ThemeMode;
  override: ThemeMode | null;
  setManualTheme: (mode: ThemeMode) => void;
  resetToAuto: () => void;
}

export function useTheme(): UseThemeResult {
  const serverThemeRaw = useDisplayStore((s) => s.theme.theme);
  const serverTheme = normalizeTheme(serverThemeRaw);
  const [override, setOverride] = useState<ThemeMode | null>(() => getStoredThemeOverride());

  const activeTheme = resolveEffectiveTheme(serverTheme, override);

  useEffect(() => {
    applyThemeToDOM(activeTheme);
  }, [activeTheme]);

  const setManualTheme = (mode: ThemeMode) => {
    setStoredThemeOverride(mode);
    setOverride(mode);
  };

  const resetToAuto = () => {
    setStoredThemeOverride(null);
    setOverride(null);
  };

  return {
    activeTheme,
    serverTheme,
    override,
    setManualTheme,
    resetToAuto,
  };
}
