import { act, render, waitFor } from '@testing-library/react';
import { lazy, type JSX } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Carousel } from '../carousel/Carousel';
import { WIDGET_COMPONENTS } from './registry';
import { WidgetHost } from './WidgetHost';
import { useDisplayStore } from '../store';
import type { ScreensResponse } from '../sse/types';
import { fakeIdleClock, runIdleSteps, stubScreensApi } from '../test-utils/idleClock';
import { seedWidget, widgetMeta } from '../test-utils/widget';

const initial = useDisplayStore.getState();

// Widgets on the three panes around screen 1: clock on screens 0, 1 and 2; weather on screen 1.
const screens: ScreensResponse = {
  current_screen: 1,
  interval_seconds: 30,
  screens: [
    {
      index: 0,
      widgets: [
        { widget_id: 'a-0', type: 'clock', origin: [0, 0], dimensions: [2, 1] },
        { widget_id: 'shared', type: 'clock', origin: [2, 0], dimensions: [2, 1] },
      ],
    },
    {
      index: 1,
      widgets: [
        { widget_id: 'b-1', type: 'weather-forecast', origin: [0, 0], dimensions: [3, 2] },
        { widget_id: 'b-2', type: 'clock', origin: [3, 0], dimensions: [3, 1] },
      ],
    },
    {
      index: 2,
      widgets: [{ widget_id: 'c-2', type: 'clock', origin: [0, 1], dimensions: [6, 1] }],
    },
  ],
};

const CLOCK_IDS = ['a-0', 'shared', 'b-2', 'c-2'];

/** Number of widget detail fetches for `id` so far. */
function hydrations(fetchMock: ReturnType<typeof stubScreensApi>, id: string): number {
  return fetchMock.mock.calls.filter(([url]) => url === `api/widgets/${id}`).length;
}

/** Lets the layout fetch, the mount hydrates and any reload hydrates settle. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

/** Lets neighbour panes finish their idle-slot widget mounts (#803; 16 ms timer fallback in jsdom). */
async function mountNeighbours() {
  await runIdleSteps();
  await settle();
}

function reload(type: string) {
  act(() => {
    useDisplayStore.getState().applyEvents([{ type: 'widget.reload', data: { type } }]);
  });
}

describe('WidgetHost widget.reload', () => {
  beforeEach(() => {
    fakeIdleClock();
    useDisplayStore.setState(initial, true);
    useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 1, totalScreens: 3 } });
  });

  it('re-hydrates each mounted widget of the reloaded type exactly once, on every pane', async () => {
    const fetchMock = stubScreensApi(screens);
    render(<Carousel />);
    await settle();
    await mountNeighbours();
    const mounted = Object.fromEntries(CLOCK_IDS.map((id) => [id, hydrations(fetchMock, id)]));
    expect(mounted).toEqual({ 'a-0': 1, shared: 1, 'b-2': 1, 'c-2': 1 });
    const weatherBefore = hydrations(fetchMock, 'b-1');

    reload('clock');
    await settle();

    for (const id of CLOCK_IDS) expect(hydrations(fetchMock, id)).toBe(2);
    expect(hydrations(fetchMock, 'b-1')).toBe(weatherBefore);
  });

  it('defers a reload while paused and re-hydrates once on resume', async () => {
    const fetchMock = stubScreensApi(screens);
    render(<Carousel />);
    await settle();
    await mountNeighbours();

    act(() => { useDisplayStore.getState().pause(); });
    reload('clock');
    reload('clock');
    await settle();
    for (const id of CLOCK_IDS) expect(hydrations(fetchMock, id)).toBe(1);

    act(() => { useDisplayStore.getState().resume(); });
    await settle();
    for (const id of CLOCK_IDS) expect(hydrations(fetchMock, id)).toBe(2);
    expect(hydrations(fetchMock, 'b-1')).toBe(1);
  });

  it('does not re-hydrate on mount for a reload that arrived before the widget had its type', async () => {
    useDisplayStore.setState({ widgetReloads: { clock: 3 } });
    const fetchMock = stubScreensApi(screens);
    render(<Carousel />);
    await settle();
    await mountNeighbours();
    for (const id of CLOCK_IDS) expect(hydrations(fetchMock, id)).toBe(1);
  });
});

describe('WidgetHost reload during the first hydrate', () => {
  beforeEach(() => {
    useDisplayStore.setState(initial, true);
  });

  const cell = () => <WidgetHost id="a-0" origin={[0, 0]} dimensions={[1, 1]} />;

  /** A gate that holds the first detail fetch for a-0 until `release` is called. */
  function gate() {
    let release!: () => void;
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { until, release };
  }

  it('re-hydrates exactly once after the first fetch when a reload of its type arrived in flight', async () => {
    const held = gate();
    const fetchMock = stubScreensApi(screens, { hold: { id: 'a-0', until: held.until } });
    render(cell());
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(1);

    reload('clock');
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(1);

    held.release();
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(2);
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(2);
  });

  it('defers a reload that arrived in flight while paused, then re-hydrates once on resume', async () => {
    const held = gate();
    const fetchMock = stubScreensApi(screens, { hold: { id: 'a-0', until: held.until } });
    act(() => { useDisplayStore.getState().pause(); });
    render(cell());
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(1);

    reload('clock');
    await settle();
    held.release();
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(1);

    act(() => { useDisplayStore.getState().resume(); });
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(2);
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(2);
  });
});

describe('WidgetHost remount', () => {
  beforeEach(() => {
    useDisplayStore.setState(initial, true);
  });

  const cell = () => <WidgetHost id="a-0" origin={[0, 0]} dimensions={[1, 1]} />;

  it('re-hydrates on remount when a reload of its type arrived while it was unmounted', async () => {
    const fetchMock = stubScreensApi(screens);
    const first = render(cell());
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(1);

    first.unmount();
    reload('clock');
    render(cell());
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(2);
  });

  it('does not re-hydrate on remount when no reload arrived while it was unmounted', async () => {
    const fetchMock = stubScreensApi(screens);
    const first = render(cell());
    await settle();

    first.unmount();
    render(cell());
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(1);
  });
});

describe('WidgetHost hydrate rejection', () => {
  beforeEach(() => {
    useDisplayStore.setState(initial, true);
  });

  const cell = () => <WidgetHost id="a-0" origin={[0, 0]} dimensions={[1, 1]} />;

  it('catches and logs warning on initial hydrate rejection', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => Promise.reject(new Error('Network offline'))),
    );

    render(cell());
    await settle();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[mirrormere] widget a-0 hydrate failed:'),
      expect.any(Error),
    );
  });

  it('catches and logs warning on reload hydrate rejection', async () => {
    const fetchMock = stubScreensApi(screens);
    render(cell());
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(1);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockImplementation(async (url: string) => {
      if (url === 'api/widgets/a-0') {
        throw new Error('Reload fetch failed');
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    reload('clock');
    await settle();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[mirrormere] widget a-0 reload hydrate failed:'),
      expect.any(Error),
    );
  });
});

describe('WidgetHost dimension change', () => {
  beforeEach(() => {
    useDisplayStore.setState(initial, true);
  });

  it('re-hydrates with fresh fetch when dimensions prop changes', async () => {
    const fetchMock = stubScreensApi(screens);
    const { rerender } = render(<WidgetHost id="a-0" origin={[0, 0]} dimensions={[1, 1]} />);
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(1);

    // Update store meta dimensions to [1, 1] so it matches current
    const currentEntry = useDisplayStore.getState().widgets['a-0'];
    expect(currentEntry?.meta?.dimensions).toEqual([1, 1]);

    // Rerender with changed dimensions [2, 1]
    rerender(<WidgetHost id="a-0" origin={[0, 0]} dimensions={[2, 1]} />);
    await settle();
    expect(hydrations(fetchMock, 'a-0')).toBe(2);
  });
});

describe('WidgetHost lazy Suspense fallback', () => {
  beforeEach(() => {
    useDisplayStore.setState(initial, true);
  });

  it('shows the widget-card-placeholder while a lazy widget chunk is loading and swaps in the widget on resolve', async () => {
    let resolveChunk!: (mod: { default: () => JSX.Element }) => void;
    const LazyStub = lazy(
      () =>
        new Promise<{ default: () => JSX.Element }>((resolve) => {
          resolveChunk = resolve;
        }),
    );
    (WIDGET_COMPONENTS as Record<string, unknown>)['lazy-test-widget'] = LazyStub;
    try {
      seedWidget('lazy-1', widgetMeta('lazy-test-widget', {}, [1, 1]), {}, 'healthy');
      const { container } = render(<WidgetHost id="lazy-1" origin={[0, 0]} dimensions={[1, 1]} />);

      const placeholder = container.querySelector('.widget-card-placeholder');
      expect(placeholder).not.toBeNull();
      expect(placeholder?.textContent).toBe('lazy-test-widget');

      act(() => {
        resolveChunk({ default: () => <div data-testid="lazy-loaded">ready</div> });
      });

      await waitFor(() => {
        expect(container.querySelector('[data-testid="lazy-loaded"]')?.textContent).toBe('ready');
      });
      expect(container.querySelector('.widget-card-placeholder')).toBeNull();
    } finally {
      delete (WIDGET_COMPONENTS as Record<string, unknown>)['lazy-test-widget'];
    }
  });

  it('degrades to widget-card-placeholder without crashing when a lazy widget chunk fails to load', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const LazyFail = lazy(() => Promise.reject(new Error('404 chunk missing')));
    (WIDGET_COMPONENTS as Record<string, unknown>)['lazy-fail-widget'] = LazyFail;
    try {
      seedWidget('lazy-fail-1', widgetMeta('lazy-fail-widget', {}, [1, 1]), {}, 'healthy');
      const { container } = render(
        <div data-testid="app-root">
          <WidgetHost id="lazy-fail-1" origin={[0, 0]} dimensions={[1, 1]} />
        </div>,
      );

      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          '[mirrormere] lazy chunk "widget:lazy-fail-widget" failed to load:',
          expect.any(Error),
        );
      });

      expect(container.querySelector('[data-testid="app-root"]')).not.toBeNull();
      const placeholder = container.querySelector('.widget-card-placeholder');
      expect(placeholder).not.toBeNull();
      expect(placeholder?.textContent).toBe('lazy-fail-widget');
      expect(consoleErrorSpy).toHaveBeenCalled();
    } finally {
      delete (WIDGET_COMPONENTS as Record<string, unknown>)['lazy-fail-widget'];
    }
  });
});

describe('WidgetHost Card padding and clipping', () => {
  beforeEach(() => {
    useDisplayStore.setState(initial, true);
  });

  it('keeps default padding for school-day weather without current conditions and drops padding once current conditions arrive', () => {
    seedWidget('wx-empty', widgetMeta('weather-forecast', { mode: 'school-day' }, [2, 1]), undefined, 'loading');
    const empty = render(<WidgetHost id="wx-empty" origin={[0, 0]} dimensions={[2, 1]} />);
    const emptyCard = empty.container.querySelector('.widget-card');
    expect(emptyCard?.getAttribute('data-padding')).toBe('default');
    expect(emptyCard?.classList.contains('flex')).toBe(true);
    expect(emptyCard?.classList.contains('flex-col')).toBe(true);
    expect(emptyCard?.classList.contains('overflow-hidden')).toBe(true);
    empty.unmount();

    seedWidget('wx-error', widgetMeta('weather-forecast', { mode: 'school-day' }, [2, 1]), {}, 'error');
    const errored = render(<WidgetHost id="wx-error" origin={[0, 0]} dimensions={[2, 1]} />);
    expect(errored.container.querySelector('.widget-card')?.getAttribute('data-padding')).toBe('default');
    errored.unmount();

    seedWidget('wx-array', widgetMeta('weather-forecast', { mode: 'school-day' }, [2, 1]), [], 'error');
    const arrData = render(<WidgetHost id="wx-array" origin={[0, 0]} dimensions={[2, 1]} />);
    expect(arrData.container.querySelector('.widget-card')?.getAttribute('data-padding')).toBe('default');
    arrData.unmount();

    seedWidget('wx-ready', widgetMeta('weather-forecast', { mode: 'school-day' }, [2, 1]), { current: { temperature: 64 } }, 'healthy');
    const ready = render(<WidgetHost id="wx-ready" origin={[0, 0]} dimensions={[2, 1]} />);
    expect(ready.container.querySelector('.widget-card')?.getAttribute('data-padding')).toBe('none');
    ready.unmount();

    seedWidget('wx-pascal', widgetMeta('weather-forecast', { mode: 'school-day' }, [2, 1]), { Current: { temperature: 64 } }, 'healthy');
    const pascal = render(<WidgetHost id="wx-pascal" origin={[0, 0]} dimensions={[2, 1]} />);
    expect(pascal.container.querySelector('.widget-card')?.getAttribute('data-padding')).toBe('none');
    pascal.unmount();

    seedWidget('wx-flat', widgetMeta('weather-forecast', { mode: 'school-day' }, [2, 1]), { temperature: 64 }, 'healthy');
    const flat = render(<WidgetHost id="wx-flat" origin={[0, 0]} dimensions={[2, 1]} />);
    expect(flat.container.querySelector('.widget-card')?.getAttribute('data-padding')).toBe('none');
    flat.unmount();

    seedWidget('wx-normal', widgetMeta('weather-forecast', {}, [2, 1]), { current: { temperature: 64 } }, 'healthy');
    const normal = render(<WidgetHost id="wx-normal" origin={[0, 0]} dimensions={[2, 1]} />);
    expect(normal.container.querySelector('.widget-card')?.getAttribute('data-padding')).toBe('default');
    normal.unmount();
  });
});

