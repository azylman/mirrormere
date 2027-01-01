import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useDisplayStore } from '../store';
import {
  STORAGE_KEY_THEME_OVERRIDE,
  applyThemeToDOM,
  getStoredThemeOverride,
  normalizeTheme,
  resolveEffectiveTheme,
  setStoredThemeOverride,
  useTheme,
} from './theme';

function ThemeHookHarness() {
  const { activeTheme, serverTheme, override, setManualTheme, resetToAuto } = useTheme();
  return (
    <div
      id="theme-harness"
      data-active={activeTheme}
      data-server={serverTheme}
      data-override={override ?? 'none'}
    >
      <button id="set-day" type="button" onClick={() => { setManualTheme('day'); }}>Day</button>
      <button id="set-night" type="button" onClick={() => { setManualTheme('night'); }}>Night</button>
      <button id="set-auto" type="button" onClick={() => { resetToAuto(); }}>Auto</button>
    </div>
  );
}

describe('theme pure helpers', () => {
  it('normalizeTheme maps values correctly', () => {
    expect(normalizeTheme('night')).toBe('night');
    expect(normalizeTheme('day')).toBe('day');
    expect(normalizeTheme(null)).toBe('day');
    expect(normalizeTheme(undefined)).toBe('day');
    expect(normalizeTheme('other')).toBe('day');
  });

  it('getStoredThemeOverride and setStoredThemeOverride interact with storage correctly', () => {
    const mockStorage: Record<string, string> = {};
    const storage = {
      getItem: (key: string) => mockStorage[key] ?? null,
      setItem: (key: string, val: string) => {
        mockStorage[key] = val;
      },
      removeItem: (key: string) => {
        delete mockStorage[key];
      },
    };

    expect(getStoredThemeOverride(storage)).toBeNull();

    setStoredThemeOverride('night', storage);
    expect(getStoredThemeOverride(storage)).toBe('night');

    setStoredThemeOverride('day', storage);
    expect(getStoredThemeOverride(storage)).toBe('day');

    setStoredThemeOverride(null, storage);
    expect(getStoredThemeOverride(storage)).toBeNull();

    // Exception handling resilience (SecurityError/QuotaExceededError)
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(getStoredThemeOverride(throwingStorage)).toBeNull();
    expect(() => { setStoredThemeOverride('day', throwingStorage); }).not.toThrow();
    expect(() => { setStoredThemeOverride(null, throwingStorage); }).not.toThrow();
  });

  it('resolveEffectiveTheme prioritizes override over serverTheme', () => {
    expect(resolveEffectiveTheme('day', 'night')).toBe('night');
    expect(resolveEffectiveTheme('night', 'day')).toBe('day');
    expect(resolveEffectiveTheme('night', null)).toBe('night');
    expect(resolveEffectiveTheme('day', null)).toBe('day');
  });
});

describe('applyThemeToDOM', () => {
  let meta: HTMLMetaElement;
  let appEl: HTMLDivElement;

  beforeEach(() => {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    document.head.appendChild(meta);

    appEl = document.createElement('div');
    appEl.id = 'mirrormere-app';
    document.body.appendChild(appEl);

    document.documentElement.style.setProperty('--ae-dark-canvas', '#181825');
    document.documentElement.style.setProperty('--ae-light-canvas', '#eff1f5');
  });

  afterEach(() => {
    if (meta.parentNode) meta.parentNode.removeChild(meta);
    if (appEl.parentNode) appEl.parentNode.removeChild(appEl);
    delete document.documentElement.dataset.theme;
    document.documentElement.classList.remove('dark', 'light');
    document.documentElement.style.removeProperty('--ae-dark-canvas');
    document.documentElement.style.removeProperty('--ae-light-canvas');
    delete document.body.dataset.theme;
  });

  it('sets data-theme="dark"|"light" and dark/light classes on html only, clears stale body/app attrs, and updates meta theme-color', () => {
    document.body.dataset.theme = 'day';
    appEl.dataset.theme = 'day';

    applyThemeToDOM('night', document);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('light')).toBe(false);
    expect(document.body.dataset.theme).toBeUndefined();
    expect(appEl.dataset.theme).toBeUndefined();
    expect(meta.getAttribute('content')).toBe('#181825');

    applyThemeToDOM('day', document);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.body.dataset.theme).toBeUndefined();
    expect(appEl.dataset.theme).toBeUndefined();
    expect(meta.getAttribute('content')).toBe('#eff1f5');

    // Creates meta theme-color tag if none exists
    meta.remove();
    applyThemeToDOM('night', document);
    const createdMeta = document.querySelector('meta[name="theme-color"]');
    expect(createdMeta).not.toBeNull();
    expect(createdMeta?.getAttribute('content')).toBe('#181825');
    createdMeta?.remove();
  });

  it('skips redundant DOM mutations when theme is already applied', () => {
    applyThemeToDOM('night', document);

    const observer = new MutationObserver(() => {});
    observer.observe(document.documentElement, { attributes: true });
    observer.observe(meta, { attributes: true });

    try {
      applyThemeToDOM('night', document);
      expect(observer.takeRecords()).toHaveLength(0);

      // Switching theme writes data-theme, style (colorScheme), class, and meta content in one mutation each.
      applyThemeToDOM('day', document);
      const records = observer.takeRecords();
      expect(records.map((r) => [r.target, r.attributeName])).toEqual([
        [document.documentElement, 'data-theme'],
        [document.documentElement, 'style'],
        [document.documentElement, 'class'],
        [meta, 'content'],
      ]);
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(document.documentElement.style.colorScheme).toBe('light');
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(document.documentElement.classList.contains('dark')).toBe(false);
      expect(meta.getAttribute('content')).toBe('#eff1f5');
    } finally {
      observer.disconnect();
    }
  });

  it('leaves meta theme-color untouched when canvas CSS token is absent', () => {
    document.documentElement.style.removeProperty('--ae-dark-canvas');
    meta.setAttribute('content', '#181825');
    applyThemeToDOM('night', document);
    expect(meta.getAttribute('content')).toBe('#181825');
  });
});

describe('useTheme hook', () => {
  let appEl: HTMLDivElement;

  beforeEach(() => {
    window.localStorage.removeItem(STORAGE_KEY_THEME_OVERRIDE);
    useDisplayStore.setState({
      theme: { theme: 'day' },
    });
    appEl = document.createElement('div');
    appEl.id = 'mirrormere-app';
    document.body.appendChild(appEl);
  });

  afterEach(() => {
    window.localStorage.removeItem(STORAGE_KEY_THEME_OVERRIDE);
    if (appEl.parentNode) appEl.parentNode.removeChild(appEl);
    delete document.documentElement.dataset.theme;
    document.documentElement.classList.remove('dark', 'light');
    delete document.body.dataset.theme;
  });

  it('syncs server theme and allows manual override and reset to auto', () => {
    const { container } = render(<ThemeHookHarness />);
    const harness = container.querySelector('#theme-harness') as HTMLDivElement;
    expect(harness.dataset.active).toBe('day');
    expect(harness.dataset.override).toBe('none');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    act(() => {
      (container.querySelector('#set-night') as HTMLButtonElement).click();
    });
    expect(harness.dataset.active).toBe('night');
    expect(harness.dataset.override).toBe('night');
    expect(window.localStorage.getItem(STORAGE_KEY_THEME_OVERRIDE)).toBe('night');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('light')).toBe(false);

    // Server theme updates do not clobber manual override
    act(() => {
      useDisplayStore.setState({ theme: { theme: 'day' } });
    });
    expect(harness.dataset.active).toBe('night');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    // Reset to auto restores server theme
    act(() => {
      (container.querySelector('#set-auto') as HTMLButtonElement).click();
    });
    expect(harness.dataset.active).toBe('day');
    expect(harness.dataset.override).toBe('none');
    expect(window.localStorage.getItem(STORAGE_KEY_THEME_OVERRIDE)).toBeNull();
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
});
