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
    const menu = await waitFor(
      () => {
        const el = document.querySelector<HTMLDivElement>('#header-settings-menu');
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: 3000 },
    );
    expect(menu.dataset.preventScreenSwipe).toBe('true');
    expect(document.querySelector('#settings-theme-status')?.textContent).toBe('Auto · Day');
    expect(document.querySelector('#header-layout-btn')).toBeNull();

    // Switch to Night
    fireEvent.click(document.querySelector('#settings-theme-night') as HTMLButtonElement);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(trigger.dataset.theme).toBe('night');
    expect(trigger.dataset.themeMode).toBe('manual');
    expect(document.querySelector('#settings-theme-status')?.textContent).toBe('Night');
    expect(window.localStorage.getItem(STORAGE_KEY_THEME_OVERRIDE)).toBe('night');

    // Re-clicking active Night toggle keeps Night selected (does not deselect)
    fireEvent.click(document.querySelector('#settings-theme-night') as HTMLButtonElement);
    expect(trigger.dataset.theme).toBe('night');
    expect(trigger.dataset.themeMode).toBe('manual');
    expect(window.localStorage.getItem(STORAGE_KEY_THEME_OVERRIDE)).toBe('night');

    // Switch to Day manual
    fireEvent.click(document.querySelector('#settings-theme-day') as HTMLButtonElement);
    expect(document.documentElement.dataset.theme).toBe('light');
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
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBeNull();
  });

  it('immediately unmounts popover when layoutEditorOpen becomes true externally and stays closed on exit', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ allow_layout_edit: true }), { status: 200 }),
    );
    const { container } = render(<HeaderSettingsMenu fetchImpl={fetchMock} />);
    await act(async () => {
      await Promise.resolve();
    });

    const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;
    fireEvent.click(trigger);

    await waitFor(() => {
      expect(document.querySelector('#header-settings-menu')).not.toBeNull();
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    // Flip layoutEditorOpen externally — popover must unmount synchronously without exit animation
    act(() => {
      useDisplayStore.getState().setLayoutEditorOpen(true);
    });
    expect(document.querySelector('#header-settings-menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBeNull();

    // Closing layout editor must not reopen the popover
    act(() => {
      useDisplayStore.getState().setLayoutEditorOpen(false);
    });
    expect(document.querySelector('#header-settings-menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    // Reopening settings menu works cleanly
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(document.querySelector('#header-settings-menu')).not.toBeNull();
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  it('uses fixed positioning and unmounts synchronously when dismissed via pointer', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'getAnimations');
    const pendingAnimation = {
      finished: new Promise<void>(() => {}),
      effect: { getTiming: () => ({ duration: 150, iterations: 1 }) },
    } as unknown as Animation;
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
      configurable: true,
      writable: true,
      value: () => [pendingAnimation],
    });

    try {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ allow_layout_edit: false }), { status: 200 }),
      );
      const { container } = render(<HeaderSettingsMenu fetchImpl={fetchMock} />);
      await act(async () => {
        await Promise.resolve();
      });

      const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;
      fireEvent.pointerDown(trigger);
      fireEvent.click(trigger);

      const menu = await waitFor(() => {
        const el = document.querySelector<HTMLDivElement>('#header-settings-menu');
        expect(el).not.toBeNull();
        return el!;
      });
      const positioner = menu.closest<HTMLDivElement>('.header-settings-positioner');
      expect(positioner).not.toBeNull();
      expect(positioner?.style.position).toBe('fixed');

      // Second pointer click on trigger closes and unmounts immediately even with a pending exit animation
      fireEvent.pointerDown(trigger);
      fireEvent.click(trigger);
      expect(document.querySelector('#header-settings-menu')).toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'getAnimations', originalDescriptor);
      } else {
        delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
      }
    }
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
    const menu = await waitFor(
      () => {
        const el = document.querySelector<HTMLDivElement>('#header-settings-menu');
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: 3000 },
    );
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

    const menu = await waitFor(
      () => {
        const el = document.querySelector<HTMLDivElement>('#header-settings-menu');
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: 3000 },
    );
    expect(menu.getAttribute('role')).toBe('dialog');
    expect(menu.getAttribute('data-motion')).toBe('reduced');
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

  it('manages popover focus natively on keyboard and pointer open and restores focus on close', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ allow_layout_edit: false }), { status: 200 }),
    );
    const { container } = render(<HeaderSettingsMenu fetchImpl={fetchMock} />);
    await act(async () => {
      await Promise.resolve();
    });

    const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;
    trigger.focus();

    // Keyboard open (Enter) moves focus inside #header-settings-menu
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(trigger);
    const menuKb = await waitFor(
      () => {
        const el = document.querySelector<HTMLDivElement>('#header-settings-menu');
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: 3000 },
    );
    await waitFor(() => {
      expect(menuKb.contains(document.activeElement)).toBe(true);
    });

    // Close via Escape restores focus to trigger
    fireEvent.keyDown(menuKb, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('#header-settings-menu')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });

    // Pointer open also manages focus inside #header-settings-menu and restores focus on Escape
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    const menuPtr = await waitFor(
      () => {
        const el = document.querySelector<HTMLDivElement>('#header-settings-menu');
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: 3000 },
    );
    await waitFor(() => {
      expect(menuPtr.contains(document.activeElement)).toBe(true);
    });
    fireEvent.keyDown(menuPtr, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('#header-settings-menu')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('swallows preload rejections on pointerEnter without raising an unhandled rejection', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ allow_layout_edit: false }), { status: 200 }),
    );
    const nodeProcess = (
      globalThis as unknown as {
        process: {
          on: (event: 'unhandledRejection', handler: (reason: unknown) => void) => void;
          off: (event: 'unhandledRejection', handler: (reason: unknown) => void) => void;
        };
      }
    ).process;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    nodeProcess.on('unhandledRejection', onUnhandled);

    vi.resetModules();
    vi.doMock('./HeaderSettingsPopover', () => Promise.reject(new Error('preload boom')));

    try {
      const { HeaderSettingsMenu: IsolatedMenu } = await import('./HeaderSettingsMenu');
      const { container } = render(<IsolatedMenu fetchImpl={fetchMock} />);
      await act(async () => {
        await Promise.resolve();
      });

      const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;
      fireEvent.pointerEnter(trigger);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(unhandled).toHaveLength(0);
    } finally {
      nodeProcess.off('unhandledRejection', onUnhandled);
      vi.doUnmock('./HeaderSettingsPopover');
      vi.resetModules();
    }
  });

  it('contains popover chunk load errors and retries on next tap', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ allow_layout_edit: false }), { status: 200 }),
    );

    vi.resetModules();
    let shouldFail = true;
    vi.doMock('./HeaderSettingsPopover', () => {
      const mod: Record<string, unknown> = {};
      Object.defineProperty(mod, 'HeaderSettingsPopover', {
        enumerable: true,
        get() {
          if (shouldFail) {
            throw new Error('chunk boom');
          }
          return ({ open }: { open: boolean }) =>
            open ? <div id="header-settings-menu-recovered">Recovered</div> : null;
        },
      });
      return mod;
    });

    try {
      const { HeaderSettingsMenu: IsolatedMenu } = await import('./HeaderSettingsMenu');
      const { container } = render(<IsolatedMenu fetchImpl={fetchMock} />);
      await act(async () => {
        await Promise.resolve();
      });

      const trigger = container.querySelector('#header-settings-btn') as HTMLButtonElement;
      expect(trigger).not.toBeNull();

      // Click fails gracefully and keeps trigger mounted
      fireEvent.click(trigger);
      await waitFor(() => {
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
      });
      expect(container.querySelector('#header-settings-btn')).not.toBeNull();
      expect(warnSpy).toHaveBeenCalledWith(
        '[mirrormere] lazy chunk "header-settings-popover" failed to load:',
        expect.any(Error),
      );

      // Next click retries and succeeds once chunk recovers
      shouldFail = false;
      fireEvent.click(trigger);
      await waitFor(() => {
        expect(document.querySelector('#header-settings-menu-recovered')).not.toBeNull();
      });
    } finally {
      vi.doUnmock('./HeaderSettingsPopover');
      vi.resetModules();
      warnSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });
});
