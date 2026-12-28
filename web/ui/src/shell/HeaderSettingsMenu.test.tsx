import { act, fireEvent, render, waitFor } from '@testing-library/react';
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
    expect(trigger.dataset.open).toBe('false');
    expect(trigger.dataset.theme).toBe('day');
    expect(trigger.dataset.themeMode).toBe('auto');
    expect(document.querySelector('#header-settings-menu')).toBeNull();

    // Open popover
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.dataset.open).toBe('true');
    const menu = await waitFor(() => {
      const el = document.querySelector<HTMLDivElement>('#header-settings-menu');
      expect(el).not.toBeNull();
      return el!;
    });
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

    const layoutBtn = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('#header-layout-btn');
      expect(el).not.toBeNull();
      return el!;
    });

    fireEvent.click(layoutBtn);
    expect(useDisplayStore.getState().layoutEditorOpen).toBe(true);
    expect(document.querySelector('#header-settings-menu')).toBeNull();
  });

  it('closes popover on outside dismiss and Escape key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ allow_layout_edit: true }), { status: 200 }),
    );
    const { container } = render(<HeaderSettingsMenu fetchImpl={fetchMock} />);
    await act(async () => {
      await Promise.resolve();
    });

    const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;

    // Open and close via outside dismiss (Base UI dismisses on intentional outside click)
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(document.querySelector('#header-settings-menu')).not.toBeNull();
    });
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);
    fireEvent.pointerUp(document.body);
    fireEvent.mouseUp(document.body);
    fireEvent.click(document.body);
    await waitFor(() => {
      expect(document.querySelector('#header-settings-menu')).toBeNull();
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.dataset.open).toBe('false');

    // Open and close via Escape
    fireEvent.click(trigger);
    const menu = await waitFor(() => {
      const el = document.querySelector<HTMLDivElement>('#header-settings-menu');
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('#header-settings-menu')).toBeNull();
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.dataset.open).toBe('false');
  });

  it('handles layout editor fetch rejection gracefully and keeps trigger toggling', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn().mockRejectedValue(new Error('Network down'));
    const { container } = render(<HeaderSettingsMenu fetchImpl={fetchMock} />);
    await act(async () => {
      await Promise.resolve();
    });

    const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;
    fireEvent.click(trigger);

    const menu = await waitFor(() => {
      const el = document.querySelector<HTMLDivElement>('#header-settings-menu');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(menu.getAttribute('role')).toBe('dialog');
    expect(menu.getAttribute('aria-label')).toBe('Display Settings');
    expect(document.querySelector('#header-layout-btn')).toBeNull();

    // Clicking trigger again closes the popover
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(document.querySelector('#header-settings-menu')).toBeNull();
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});
