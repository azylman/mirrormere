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
  d.documentElement.dataset.theme = normalized;
  d.documentElement.classList.toggle('dark', normalized === 'night');
  d.documentElement.classList.toggle('light', normalized === 'day');
  d.body.dataset.theme = normalized;
  const appEl = d.getElementById('mirrormere-app');
  if (appEl?.dataset) {
    appEl.dataset.theme = normalized;
  }
  let metaTheme = d.querySelector('meta[name="theme-color"]');
  if (!metaTheme) {
    metaTheme = d.createElement('meta');
    metaTheme.setAttribute('name', 'theme-color');
    d.head.appendChild(metaTheme);
  }
  metaTheme.setAttribute('content', normalized === 'night' ? '#3b364c' : '#f8f5ee');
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
