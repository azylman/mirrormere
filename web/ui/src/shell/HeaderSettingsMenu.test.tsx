import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDisplayStore } from '../store';
import { HeaderSettingsMenu } from './HeaderSettingsMenu';
import { STORAGE_KEY_THEME_OVERRIDE } from './theme';

describe('HeaderSettingsMenu component', () => {
  let appEl: HTMLDivElement;

  beforeEach(() => {
    window.localStorage.removeItem(STORAGE_KEY_THEME_OVERRIDE);
    useDisplayStore.setState({
      theme: { theme: 'day' },
      layoutEditorOpen: false,
    });
    appEl = document.createElement('div');
    appEl.id = 'mirrormere-app';
    document.body.appendChild(appEl);
  });

  afterEach(() => {
    window.localStorage.removeItem(STORAGE_KEY_THEME_OVERRIDE);
    if (appEl.parentNode) appEl.parentNode.removeChild(appEl);
    delete document.documentElement.dataset.theme;
    delete document.body.dataset.theme;
  });

  it('renders trigger button and toggles settings popover with theme controls', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ allow_layout_edit: false }), { status: 200 }),
    );
    const { container } = render(<HeaderSettingsMenu fetchImpl={fetchMock} />);
    await act(async () => {
      await Promise.resolve();
    });

    const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.dataset.theme).toBe('day');
    expect(trigger.dataset.themeMode).toBe('auto');
    expect(document.querySelector('#header-settings-menu')).toBeNull();

    // Open popover
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = document.querySelector('#header-settings-menu') as HTMLDivElement;
    expect(menu).not.toBeNull();
    expect(menu.dataset.preventScreenSwipe).toBe('true');
    expect(document.querySelector('#settings-theme-status')?.textContent).toBe('Auto · Day');
    expect(document.querySelector('#header-layout-btn')).toBeNull();

    // Switch to Night
    fireEvent.click(document.querySelector('#settings-theme-night') as HTMLButtonElement);
    expect(document.documentElement.dataset.theme).toBe('night');
    expect(trigger.dataset.theme).toBe('night');
    expect(trigger.dataset.themeMode).toBe('manual');
    expect(document.querySelector('#settings-theme-status')?.textContent).toBe('Night');
    expect(window.localStorage.getItem(STORAGE_KEY_THEME_OVERRIDE)).toBe('night');

    // Switch to Day manual
    fireEvent.click(document.querySelector('#settings-theme-day') as HTMLButtonElement);
    expect(document.documentElement.dataset.theme).toBe('day');
    expect(trigger.dataset.themeMode).toBe('manual');
    expect(document.querySelector('#settings-theme-status')?.textContent).toBe('Day');
    expect(window.localStorage.getItem(STORAGE_KEY_THEME_OVERRIDE)).toBe('day');

    // Switch back to Auto
    fireEvent.click(document.querySelector('#settings-theme-auto') as HTMLButtonElement);
    expect(trigger.dataset.themeMode).toBe('auto');
    expect(document.querySelector('#settings-theme-status')?.textContent).toBe('Auto · Day');
    expect(window.localStorage.getItem(STORAGE_KEY_THEME_OVERRIDE)).toBeNull();
  });

  it('shows Edit Layout action when allowed, opens layout editor, and closes menu', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ allow_layout_edit: true }), { status: 200 }),
    );
    const { container } = render(<HeaderSettingsMenu fetchImpl={fetchMock} />);
    await act(async () => {
      await Promise.resolve();
    });

    const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;
    fireEvent.click(trigger);

    const layoutBtn = document.querySelector('#header-layout-btn') as HTMLButtonElement;
    expect(layoutBtn).not.toBeNull();

    fireEvent.click(layoutBtn);
    expect(useDisplayStore.getState().layoutEditorOpen).toBe(true);
    expect(document.querySelector('#header-settings-menu')).toBeNull();
  });

  it('closes popover on outside pointerdown and Escape key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ allow_layout_edit: true }), { status: 200 }),
    );
    const { container } = render(<HeaderSettingsMenu fetchImpl={fetchMock} />);
    await act(async () => {
      await Promise.resolve();
    });

    const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;

    // Open and close via outside pointerdown
    fireEvent.click(trigger);
    expect(document.querySelector('#header-settings-menu')).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(document.querySelector('#header-settings-menu')).toBeNull();

    // Open and close via Escape
    fireEvent.click(trigger);
    expect(document.querySelector('#header-settings-menu')).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.querySelector('#header-settings-menu')).toBeNull();
  });

  it('handles resize while open and layout editor fetch rejection gracefully', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn().mockRejectedValue(new Error('Network down'));
    const { container } = render(<HeaderSettingsMenu fetchImpl={fetchMock} />);
    await act(async () => {
      await Promise.resolve();
    });

    const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      top: 16,
      left: 1000,
      bottom: 68,
      right: 1052,
      width: 52,
      height: 52,
      x: 1000,
      y: 16,
      toJSON: () => ({}),
    });

    fireEvent.click(trigger);
    const menu = document.querySelector('#header-settings-menu') as HTMLDivElement;
    expect(menu).not.toBeNull();
    expect(menu.style.top).toBe('80px');
    expect(document.querySelector('#header-layout-btn')).toBeNull();

    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(menu.style.top).toBe('80px');
    warnSpy.mockRestore();
  });
});
