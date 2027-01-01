import { act, render } from '@testing-library/react';
import { Profiler, useContext, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDisplayStore } from '../store';
import type { ScreenLayout, ScreensResponse } from '../sse/types';
import captureSource from '../../../../sidecars/eink-renderer/src/capture.js?raw';
import { Carousel, panesFor, paneKey, SCREEN_SELECT_DEBOUNCE_MS } from './Carousel';
import { SETTLE_FALLBACK_MS } from './track';
import { PaneContext } from './PaneContext';
import { BOOT_SETTLE_MS, Screen, scheduleIdleStep } from './Screen';
import { WIDGET_COMPONENTS } from '../widgets/registry';
import { itemAt } from '../test-utils/lookup';
import { fakeIdleClock, runIdleSteps, stubScreensApi } from '../test-utils/idleClock';

const initial = useDisplayStore.getState();

const layout: ScreenLayout[] = [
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
];

const screens: ScreensResponse = { current_screen: 1, interval_seconds: 30, screens: layout };

/**
 * The settle predicate from the e-ink renderer, read from its source so the test
 * evaluates the real expression. Raw import keeps the Node-only sidecar out of the bundle.
 */
function settlePredicate(): boolean {
  const match = /SETTLE_PREDICATE_EXPRESSION = `([\s\S]*?)`;/.exec(captureSource);
  if (!match) throw new Error('SETTLE_PREDICATE_EXPRESSION not found in capture.js');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- evaluates the real predicate source from capture.js
  return new Function(`return (${match[1]});`)() as boolean;
}

function gridCanvas(): HTMLElement | null {
  return document.querySelector<HTMLElement>('#grid-canvas');
}

describe('panesFor and paneKey', () => {
  it('mounts previous, current and next in stable 0..total-1 order, wrapping', () => {
    expect(panesFor(0, 3)).toEqual([
      { index: 0, offset: 0 },
      { index: 1, offset: 1 },
      { index: 2, offset: -1 },
    ]);
  });

  it('mounts only the current pane with one screen', () => {
    expect(panesFor(0, 1)).toEqual([{ index: 0, offset: 0 }]);
  });

  it('mounts only 2 panes for 2 screens in stable 0..1 order without cloning', () => {
    expect(panesFor(0, 2)).toEqual([
      { index: 0, offset: 0 },
      { index: 1, offset: 1 },
    ]);
    expect(panesFor(1, 2)).toEqual([
      { index: 0, offset: 1 },
      { index: 1, offset: 0 },
    ]);
    const panes = panesFor(0, 2);
    expect(panes.map((pane) => paneKey(pane))).toEqual(['0', '1']);
  });

  it('keys by screen index so every pane keeps its DOM when it becomes current', () => {
    expect(panesFor(1, 3).map((pane) => paneKey(pane))).toEqual(['0', '1', '2']);
  });

  it('mounts all screens with non-neighbors parked (offset: null) in stable 0..total-1 order when total >= 4', () => {
    expect(panesFor(0, 4)).toEqual([
      { index: 0, offset: 0 },
      { index: 1, offset: 1 },
      { index: 2, offset: null },
      { index: 3, offset: -1 },
    ]);
    expect(panesFor(2, 5)).toEqual([
      { index: 0, offset: null },
      { index: 1, offset: -1 },
      { index: 2, offset: 0 },
      { index: 3, offset: 1 },
      { index: 4, offset: null },
    ]);
  });
});

describe('Carousel', () => {
  beforeEach(() => {
    useDisplayStore.setState(initial, true);
    useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 1, totalScreens: 3 } });
  });

  afterEach(() => {
    useDisplayStore.setState(initial, true);
    document.body.innerHTML = '';
    document.body.removeAttribute('data-animating');
    delete document.body.dataset.node;
    window.history.replaceState({}, '', '/');
  });

  it('loads the layout on mount and mounts every widget of the three panes', async () => {
    fakeIdleClock();
    const fetchMock = stubScreensApi(screens);
    render(<Carousel />);
    await act(async () => {});
    await runIdleSteps();

    expect(fetchMock).toHaveBeenCalledWith('api/screens', expect.anything());
    const hydrated = fetchMock.mock.calls
      .map(([url]) => url)
      .filter((url) => url.startsWith('api/widgets/') && !url.endsWith('/render'))
      .sort();
    expect(hydrated).toEqual(['api/widgets/a-0', 'api/widgets/b-1', 'api/widgets/b-2', 'api/widgets/c-2', 'api/widgets/shared']);
    expect(document.querySelectorAll('[data-widget-id]')).toHaveLength(5);
  });

  it('propagates ?node= to api/screens, api/widgets/{id}, and api/screen/select', async () => {
    vi.useFakeTimers();
    window.history.replaceState({}, '', '/display?node=apolosign');
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith('api/screens')) {
        return new Response(JSON.stringify(screens), { status: 200 });
      }
      if (url.startsWith('api/screen/select')) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          widget_id: 'w',
          type: 'clock',
          config: {},
          assets_base: '',
          origin: [0, 0],
          dimensions: [1, 1],
          state: 'healthy',
          data: {},
          timestamp: '2026-10-31T12:00:00Z',
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<Carousel />);
    await act(async () => {});

    expect(fetchMock).toHaveBeenCalledWith('api/screens?node=apolosign', expect.anything());
    const dot = document.querySelector<HTMLButtonElement>('.screen-indicator-dot');
    expect(dot).not.toBeNull();
    act(() => {
      dot?.click();
      const track = document.querySelector<HTMLElement>('.carousel-track');
      if (track) {
        const event = new Event('transitionend');
        Object.assign(event, { propertyName: 'transform' });
        track.dispatchEvent(event);
      }
    });
    await act(async () => {
      vi.advanceTimersByTime(SCREEN_SELECT_DEBOUNCE_MS);
    });
    const urls = fetchMock.mock.calls.map(([u]) => u);
    expect(urls.some((u) => u.startsWith('api/widgets/') && u.endsWith('?node=apolosign'))).toBe(true);
    expect(urls).toContain('api/screen/select?node=apolosign');
  });

  it('puts #grid-canvas and the hydration attributes on the current pane only', async () => {
    fakeIdleClock();
    stubScreensApi(screens);
    render(<Carousel />);
    await act(async () => {});
    await runIdleSteps();

    expect(document.querySelectorAll('#grid-canvas')).toHaveLength(1);
    const canvas = gridCanvas();
    expect(canvas?.dataset.widgetCount).toBe('2');
    expect(canvas?.dataset.screenHydrated).toBe('true');
    expect(Array.from(canvas?.querySelectorAll('[data-widget-id]') ?? []).map((el) => (el as HTMLElement).dataset.widgetId)).toEqual(['b-1', 'b-2']);

    const panes = Array.from(document.querySelectorAll<HTMLElement>('.grid-pane'));
    expect(panes).toHaveLength(3);
    const neighbours = panes.filter((pane) => pane.id !== 'grid-canvas');
    expect(neighbours.every((pane) => !pane.dataset.screenHydrated && !pane.dataset.widgetCount)).toBe(true);
    // Neighbour widgets exist, but outside #grid-canvas.
    expect(neighbours.flatMap((pane) => Array.from(pane.querySelectorAll('[data-widget-id]')))).toHaveLength(3);
  });

  it('passes the e-ink settle predicate with neighbour widgets mounted', async () => {
    fakeIdleClock();
    stubScreensApi(screens);
    render(<Carousel />);
    await act(async () => {});
    await runIdleSteps();

    expect(document.readyState).toBe('complete');
    expect(settlePredicate()).toBe(true);
  });

  it('does not pass the settle predicate before the layout has loaded', () => {
    stubScreensApi(screens);
    render(<Carousel />);
    // No flush: the layout fetch has not resolved.
    expect(gridCanvas()?.dataset.screenHydrated).toBeUndefined();
    expect(settlePredicate()).toBe(false);
  });

  it('keeps the shown screen and renders nothing new when the echo names the screen already shown', async () => {
    stubScreensApi(screens);
    const onRender = vi.fn();
    render(
      <Profiler id="carousel" onRender={onRender}>
        <Carousel />
      </Profiler>,
    );
    await act(async () => {});
    const before = onRender.mock.calls.length;

    act(() => {
      useDisplayStore.getState().applyEvents([
        {
          type: 'screen.rotate',
          data: {
            current_screen: 1,
            total_screens: 3,
            interval_seconds: 30,
            widgets: itemAt(layout, 1).widgets.map((w) => ({ widget_id: w.widget_id, origin: w.origin, dimensions: w.dimensions })),
          },
        },
      ]);
    });

    expect(onRender.mock.calls.length).toBe(before);
    expect(gridCanvas()?.querySelectorAll('[data-widget-id]')).toHaveLength(2);
  });

  it('follows a store change that lands between the first render and the controller mount', async () => {
    vi.useFakeTimers();
    stubScreensApi(screens);
    useDisplayStore.setState({ screen: { ...useDisplayStore.getState().screen, currentScreen: 0 } });
    // Layout effects run after Carousel renders and before its passive effects build the
    // controller: the same gap a reconnect hydration batch can land in.
    function MoveStore() {
      useLayoutEffect(() => {
        useDisplayStore.setState({ screen: { ...useDisplayStore.getState().screen, currentScreen: 1 } });
      }, []);
      return null;
    }
    render(
      <>
        <Carousel />
        <MoveStore />
      </>,
    );
    await act(async () => {
      vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
    });
    expect(gridCanvas()?.querySelector('[data-widget-id="b-1"]')).not.toBeNull();

    // A swipe back to screen 0 still renders it.
    act(() => {
      useDisplayStore.setState({ screen: { ...useDisplayStore.getState().screen, currentScreen: 0 } });
    });
    await act(async () => {
      vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
    });
    expect(gridCanvas()?.querySelector('[data-widget-id="a-0"]')).not.toBeNull();
  });

  it('slides to a server-rotated neighbour and re-centres with the new current pane', async () => {
    vi.useFakeTimers();
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    stubScreensApi(screens);
    render(<Carousel />);
    await act(async () => {});

    const track = document.querySelector<HTMLElement>('.carousel-track');
    const oldNext = document.querySelector<HTMLElement>('.grid-pane[style*="translate3d(100%"]');
    expect(track).not.toBeNull();

    act(() => {
      useDisplayStore.setState({ screen: { ...useDisplayStore.getState().screen, currentScreen: 2 } });
    });
    expect(track?.style.transform).toBe('translate3d(-1000px, 0px, 0px)');
    expect(document.body.dataset.animating).toBe('1');

    await act(async () => {
      vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
    });

    // The pane that was next is now the current one: same DOM node, same mounted widgets.
    expect(gridCanvas()).toBe(oldNext);
    expect(track?.style.transform).toBe('');
    expect(gridCanvas()?.querySelectorAll('[data-widget-id]')).toHaveLength(1);
    expect(document.body.dataset.animating).toBe('0');
    clientWidth.mockRestore();
  });

  it('renders widget types with no registered component through the legacy fragment', async () => {
    stubScreensApi(screens);
    render(<Carousel />);
    await act(async () => {});
    const card = document.querySelector<HTMLElement>('[data-widget-id="b-2"]');
    expect(card?.className).toContain('widget-card');
    expect(card?.dataset.widgetType).toBe('clock');
    expect(card?.querySelector('.widget-legacy .legacy-label')?.textContent).toBe('legacy');
  });

  describe('selecting a screen with a dot', () => {
    function clickDot(index: number): void {
      act(() => {
        document.querySelector<HTMLButtonElement>(`[data-screen-index="${index}"]`)?.click();
      });
    }

    function activeDot(): number | null {
      const active = document.querySelector<HTMLButtonElement>('.screen-indicator-dot.active');
      return active ? Number(active.dataset.screenIndex) : null;
    }

    /** Clicks a dot, lets the slide settle, and returns once the debounced select request has been made. */
    async function selectAndSettle(index = 2): Promise<void> {
      clickDot(index);
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });
      await act(async () => {
        vi.advanceTimersByTime(SCREEN_SELECT_DEBOUNCE_MS);
      });
    }

    it('updates currentScreen immediately and defers the select request by 200 ms', async () => {
      vi.useFakeTimers();
      let seenAtRequest: number | undefined;
      const fetchMock = stubScreensApi(screens, { select: async () => {
        seenAtRequest = useDisplayStore.getState().screen.currentScreen;
        return new Response('{}', { status: 200 });
      } });
      render(<Carousel />);
      await act(async () => {});

      clickDot(2);
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });
      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);
      expect(activeDot()).toBe(2);
      expect(fetchMock).not.toHaveBeenCalledWith('api/screen/select', expect.anything());

      await act(async () => {
        vi.advanceTimersByTime(SCREEN_SELECT_DEBOUNCE_MS - 1);
      });
      expect(fetchMock).not.toHaveBeenCalledWith('api/screen/select', expect.anything());

      await act(async () => {
        vi.advanceTimersByTime(1);
      });

      expect(seenAtRequest).toBe(2);
      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);
      expect(activeDot()).toBe(2);
    });

    it('coalesces rapid screen selections into one deferred POST and reverts to the original screen on failure', async () => {
      vi.useFakeTimers();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const selectBodies: unknown[] = [];
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url === 'api/screens') {
          return new Response(JSON.stringify(screens), { status: 200 });
        }
        if (url === 'api/screen/select') {
          selectBodies.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response('', { status: 500 });
        }
        if (url.endsWith('/render')) {
          return new Response('<div class="widget-card"><span class="legacy-label">legacy</span></div>', { status: 200 });
        }
        const id = decodeURIComponent(url.replace('api/widgets/', ''));
        return new Response(
          JSON.stringify({
            widget_id: id,
            type: 'clock',
            origin: [0, 0],
            dimensions: [1, 1],
            config: {},
            state: 'healthy',
            data: {},
            timestamp: '2026-10-31T12:00:00Z',
            online: true,
            assets_base: '',
          }),
          { status: 200 },
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      render(<Carousel />);
      await act(async () => {});

      const finishSettle = () => {
        const track = document.querySelector<HTMLElement>('.carousel-track');
        if (track) {
          const event = new Event('transitionend');
          Object.assign(event, { propertyName: 'transform' });
          track.dispatchEvent(event);
        }
      };

      // Rapid back-and-forth within the 200 ms debounce window: 1 -> 2 -> 0
      clickDot(2);
      act(() => {
        finishSettle();
      });
      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);

      act(() => {
        vi.advanceTimersByTime(100);
      });
      clickDot(0);
      act(() => {
        finishSettle();
      });
      expect(useDisplayStore.getState().screen.currentScreen).toBe(0);
      expect(selectBodies).toHaveLength(0);

      // Only 100 ms left from the first click must NOT fire; timer was reset by the second click.
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      expect(selectBodies).toHaveLength(0);

      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      await act(async () => {});

      expect(selectBodies).toEqual([{ screen_index: 0 }]);
      expect(consoleError).toHaveBeenCalled();
      expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
    });

    it('ignores a stale failed select response after a newer selection starts', async () => {
      vi.useFakeTimers();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      let rejectFirst: (err: Error) => void = () => {};
      let callCount = 0;
      stubScreensApi(screens, {
        select: () => {
          callCount += 1;
          if (callCount === 1) {
            return new Promise<Response>((_, reject) => (rejectFirst = reject));
          }
          return Promise.resolve(new Response('{}', { status: 200 }));
        },
      });
      render(<Carousel />);
      await act(async () => {});

      const finishSettle = () => {
        const track = document.querySelector<HTMLElement>('.carousel-track');
        if (track) {
          const event = new Event('transitionend');
          Object.assign(event, { propertyName: 'transform' });
          track.dispatchEvent(event);
        }
      };

      await selectAndSettle(2);
      expect(callCount).toBe(1);
      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);

      // Select 0 and then back to 2 within the debounce window so the final screen matches
      // the stale in-flight request's index (2): only the generation guard prevents reverting to 1.
      clickDot(0);
      act(() => {
        finishSettle();
      });
      expect(useDisplayStore.getState().screen.currentScreen).toBe(0);

      clickDot(2);
      act(() => {
        finishSettle();
      });
      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);

      await act(async () => {
        rejectFirst(new TypeError('stale failure'));
      });
      expect(consoleError).not.toHaveBeenCalled();
      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);

      await act(async () => {
        vi.advanceTimersByTime(SCREEN_SELECT_DEBOUNCE_MS);
      });
      expect(callCount).toBe(2);
      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);
    });

    it('cancels a pending debounced select POST on unmount', async () => {
      vi.useFakeTimers();
      const fetchMock = stubScreensApi(screens);
      const { unmount } = render(<Carousel />);
      await act(async () => {});

      clickDot(2);
      act(() => {
        const track = document.querySelector<HTMLElement>('.carousel-track');
        if (track) {
          const event = new Event('transitionend');
          Object.assign(event, { propertyName: 'transform' });
          track.dispatchEvent(event);
        }
      });
      unmount();

      await act(async () => {
        vi.advanceTimersByTime(SCREEN_SELECT_DEBOUNCE_MS);
      });
      expect(fetchMock).not.toHaveBeenCalledWith('api/screen/select', expect.anything());
    });

    it('keeps the new screen when the select request succeeds', async () => {
      vi.useFakeTimers();
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});

      await selectAndSettle();
      await act(async () => {});

      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);
      expect(activeDot()).toBe(2);
    });

    it('restores the previous screen and slides back when the request rejects', async () => {
      vi.useFakeTimers();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      stubScreensApi(screens, { select: async () => {
        throw new TypeError('network down');
      } });
      render(<Carousel />);
      await act(async () => {});

      await selectAndSettle();
      await act(async () => {});

      expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
      expect(consoleError).toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });
      expect(activeDot()).toBe(1);
    });

    it('does not revert a failed select when a newer rotate has moved the screen on', async () => {
      vi.useFakeTimers();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      let rejectSelect: (err: Error) => void = () => {};
      stubScreensApi(screens, { select: () => new Promise<Response>((_, reject) => (rejectSelect = reject)) });
      render(<Carousel />);
      await act(async () => {});

      await selectAndSettle();
      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);

      act(() => {
        useDisplayStore.getState().applyEvents([
          {
            type: 'screen.rotate',
            data: {
              current_screen: 0,
              total_screens: 3,
              interval_seconds: 30,
              widgets: itemAt(layout, 0).widgets.map((w) => ({ widget_id: w.widget_id, origin: w.origin, dimensions: w.dimensions })),
            },
          },
        ]);
      });
      expect(useDisplayStore.getState().screen.currentScreen).toBe(0);

      await act(async () => {
        rejectSelect(new TypeError('network down'));
      });

      expect(consoleError).toHaveBeenCalled();
      expect(useDisplayStore.getState().screen.currentScreen).toBe(0);
    });

    it('restores the previous screen and slides back when the request returns 500', async () => {
      vi.useFakeTimers();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      stubScreensApi(screens, { select: async () => new Response('', { status: 500 }) });
      render(<Carousel />);
      await act(async () => {});

      await selectAndSettle();
      await act(async () => {});

      expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
      expect(consoleError).toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });
      expect(activeDot()).toBe(1);
    });
  });

  describe('swiping the screen indicator pill', () => {
    function pill(): HTMLElement {
      const el = document.querySelector<HTMLElement>('#screen-indicator');
      if (!el) throw new Error('#screen-indicator not rendered');
      return el;
    }

    function firePill(type: string, x: number, target: EventTarget = pill()): void {
      act(() => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, { clientX: x, clientY: 100, pointerId: 1, isPrimary: true });
        target.dispatchEvent(event);
      });
    }

    function activeDot(): number | null {
      const active = document.querySelector<HTMLButtonElement>('.screen-indicator-dot.active');
      return active ? Number(active.dataset.screenIndex) : null;
    }

    it('selects the next screen on a 60 px left swipe and captures the pointer on press', async () => {
      vi.useFakeTimers();
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});
      const capture = vi.fn();
      Object.assign(pill(), { setPointerCapture: capture });

      firePill('pointerdown', 500);
      expect(capture).toHaveBeenCalledWith(1);
      firePill('pointerup', 440);
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });

      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);
      expect(activeDot()).toBe(2);
    });

    it('does not capture a press that starts on a dot, so the dot keeps its click', async () => {
      vi.useFakeTimers();
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});
      const capture = vi.fn();
      Object.assign(pill(), { setPointerCapture: capture });
      const dot = document.querySelector<HTMLButtonElement>('[data-screen-index="0"]');
      if (!dot) throw new Error('dot 0 not rendered');

      firePill('pointerdown', 500, dot);
      expect(capture).not.toHaveBeenCalled();
    });

    it('drops the gesture on pointercancel, so a lone pointerup does nothing', async () => {
      vi.useFakeTimers();
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});

      firePill('pointerdown', 500);
      firePill('pointercancel', 500);
      firePill('pointerup', 440);
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });

      expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
      expect(activeDot()).toBe(1);
    });

    it('applies touch-none on .screen-indicator so touch drags do not fire pointercancel', async () => {
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});
      expect(pill().classList.contains('touch-none')).toBe(true);
    });
  });

  describe('handling hearth-swipe postMessage events', () => {
    it('advances to the next screen on hearth-swipe next message', async () => {
      vi.useFakeTimers();
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: { type: 'hearth-swipe', direction: 'next' },
          }),
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });

      expect(useDisplayStore.getState().screen.currentScreen).toBe(2);
    });

    it('advances to the previous screen on hearth-swipe prev message', async () => {
      vi.useFakeTimers();
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: { type: 'hearth-swipe', direction: 'prev' },
          }),
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });

      expect(useDisplayStore.getState().screen.currentScreen).toBe(0);
    });

    it('ignores unknown message types or missing direction', async () => {
      vi.useFakeTimers();
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'other-event', direction: 'next' },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'hearth-swipe', direction: 'invalid' },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            data: 'string message',
          }),
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });

      expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
    });

    it('does not advance when totalScreens is 1', async () => {
      vi.useFakeTimers();
      const oneScreen: ScreensResponse = {
        current_screen: 0,
        interval_seconds: 30,
        screens: [{ index: 0, widgets: [{ widget_id: 'a-0', type: 'clock', origin: [0, 0], dimensions: [1, 1] }] }],
      };
      stubScreensApi(oneScreen);
      useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 0, totalScreens: 1 } });
      render(<Carousel />);
      await act(async () => {});

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: { type: 'hearth-swipe', direction: 'next' },
          }),
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });

      expect(useDisplayStore.getState().screen.currentScreen).toBe(0);
    });
  });

  it('shows screen 0 when the layout shrinks under the shown screen', async () => {
    const screenOf = (index: number) => ({
      index,
      widgets: [{ widget_id: `s${index}`, type: 'clock', origin: [0, 0] as [number, number], dimensions: [1, 1] as [number, number] }],
    });
    const fourScreens: ScreensResponse = { current_screen: 3, interval_seconds: 30, screens: [0, 1, 2, 3].map(screenOf) };
    const twoScreens: ScreensResponse = { current_screen: 3, interval_seconds: 30, screens: [0, 1].map(screenOf) };
    stubScreensApi(fourScreens);
    useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 3, totalScreens: 4 } });
    render(<Carousel />);
    await act(async () => {});
    expect(gridCanvas()?.querySelector('[data-widget-id="s3"]')).not.toBeNull();

    stubScreensApi(twoScreens);
    await act(async () => {
      await useDisplayStore.getState().loadScreens();
    });
    expect(useDisplayStore.getState().screen.totalScreens).toBe(2);
    expect(gridCanvas()?.querySelector('[data-widget-id="s0"]')).not.toBeNull();
    expect(gridCanvas()?.querySelector('[data-widget-id="s3"]')).toBeNull();
  });

  it('refetches the layout when the layout version changes', async () => {
    const fetchMock = stubScreensApi(screens);
    render(<Carousel />);
    await act(async () => {});
    const screenCalls = () => fetchMock.mock.calls.filter(([url]) => url === 'api/screens').length;
    expect(screenCalls()).toBe(1);

    act(() => {
      useDisplayStore.getState().applyEvents([{ type: 'widget.reload', data: { type: 'clock' } }]);
    });
    await act(async () => {});
    expect(screenCalls()).toBe(2);
  });

  it('hides carousel viewport when entering video mode and restores it when returning to widgets mode', async () => {
    stubScreensApi(screens);
    const { container } = render(<Carousel />);
    await act(async () => {});

    const viewport = container.querySelector<HTMLElement>('.carousel-viewport');
    expect(viewport).not.toBeNull();
    expect(viewport?.classList.contains('is-hidden')).toBe(false);
    expect(viewport?.style.display).toBe('');

    act(() => {
      useDisplayStore.setState({
        video: {
          mode: 'video',
          primary: { id: 'cam', stream_url: 'http://cam/mjpeg', type: 'mjpeg' },
          pip: null,
        },
      });
    });

    expect(viewport?.classList.contains('is-hidden')).toBe(true);
    expect(viewport?.style.display).toBe('none');

    act(() => {
      useDisplayStore.setState({
        video: {
          mode: 'widgets',
          primary: null,
          pip: null,
        },
      });
    });

    expect(viewport?.classList.contains('is-hidden')).toBe(false);
    expect(viewport?.style.display).toBe('');
  });

  describe('Screen boot settle hydration', () => {
    const activePlacements = [{ widget_id: 'cur-1', type: 'clock', origin: [0, 0] as [number, number], dimensions: [2, 1] as [number, number] }];
    const neighborPlacements = [
      { widget_id: 'nbr-1', type: 'clock', origin: [0, 0] as [number, number], dimensions: [2, 1] as [number, number] },
      { widget_id: 'nbr-2', type: 'clock', origin: [2, 0] as [number, number], dimensions: [2, 1] as [number, number] },
    ];

    beforeEach(() => {
      delete window.__einkReady;
      stubScreensApi(screens);
    });

    it('hydrates the current pane immediately when ready is true', () => {
      fakeIdleClock();
      const { container } = render(<Screen index={0} offset={0} placements={activePlacements} ready />);
      const pane = container.querySelector<HTMLElement>('.grid-pane');
      expect(pane?.dataset.paneHydrated).toBe('true');
      expect(pane?.dataset.screenHydrated).toBe('true');
      expect(window.__einkReady).toBe(true);
      expect(pane?.querySelectorAll('[data-widget-id]')).toHaveLength(1);
    });

    it('defers neighbor hydration until the 1,500 ms boot settle window and idle step complete', async () => {
      fakeIdleClock();
      const { container } = render(
        <>
          <Screen index={0} offset={0} placements={activePlacements} ready />
          <Screen index={1} offset={1} placements={neighborPlacements} ready />
        </>,
      );
      const panes = container.querySelectorAll<HTMLElement>('.grid-pane');
      const neighbor = panes[1]!;

      expect(neighbor.querySelectorAll('[data-widget-id]')).toHaveLength(0);
      expect(neighbor.dataset.paneHydrated).toBeUndefined();

      await act(async () => {
        vi.advanceTimersByTime(BOOT_SETTLE_MS - 1);
      });
      expect(neighbor.querySelectorAll('[data-widget-id]')).toHaveLength(0);
      expect(neighbor.dataset.paneHydrated).toBeUndefined();

      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(neighbor.querySelectorAll('[data-widget-id]')).toHaveLength(0);

      await act(async () => {
        vi.advanceTimersByTime(16);
      });
      expect(neighbor.querySelectorAll('[data-widget-id]')).toHaveLength(1);
      expect(neighbor.dataset.paneHydrated).toBeUndefined();

      await act(async () => {
        vi.advanceTimersByTime(16);
      });
      expect(neighbor.querySelectorAll('[data-widget-id]')).toHaveLength(2);
      expect(neighbor.dataset.paneHydrated).toBe('true');
    });

    it('hydrates an unhydrated pane immediately when offset switches to 0 during the settle window', () => {
      fakeIdleClock();
      const { container, rerender } = render(
        <>
          <Screen index={0} offset={0} placements={activePlacements} ready />
          <Screen index={1} offset={1} placements={neighborPlacements} ready />
        </>,
      );
      const neighborBefore = container.querySelectorAll<HTMLElement>('.grid-pane')[1]!;
      expect(neighborBefore.querySelectorAll('[data-widget-id]')).toHaveLength(0);

      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(neighborBefore.querySelectorAll('[data-widget-id]')).toHaveLength(0);

      rerender(
        <>
          <Screen index={0} offset={-1} placements={activePlacements} ready />
          <Screen index={1} offset={0} placements={neighborPlacements} ready />
        </>,
      );

      const newlyActive = container.querySelector<HTMLElement>('#grid-canvas');
      expect(newlyActive).toBe(neighborBefore);
      expect(newlyActive?.querySelectorAll('[data-widget-id]')).toHaveLength(2);
      expect(newlyActive?.dataset.paneHydrated).toBe('true');
      expect(newlyActive?.dataset.screenHydrated).toBe('true');
      expect(window.__einkReady).toBe(true);
    });

    it('starts the settle window only after ready becomes true and clears the timer on full unmount', async () => {
      fakeIdleClock();
      const { container, rerender, unmount } = render(
        <Screen index={1} offset={1} placements={neighborPlacements} ready={false} />,
      );

      await act(async () => {
        vi.advanceTimersByTime(BOOT_SETTLE_MS * 2);
      });
      expect(container.querySelectorAll('[data-widget-id]')).toHaveLength(0);

      rerender(<Screen index={1} offset={1} placements={neighborPlacements} ready />);
      await act(async () => {
        vi.advanceTimersByTime(BOOT_SETTLE_MS - 1);
      });
      expect(container.querySelectorAll('[data-widget-id]')).toHaveLength(0);

      // Unmount during the settle window and mount fresh: timer must reset cleanly.
      unmount();
      const second = render(<Screen index={1} offset={1} placements={neighborPlacements} ready />);
      await act(async () => {
        vi.advanceTimersByTime(BOOT_SETTLE_MS - 1);
      });
      expect(second.container.querySelectorAll('[data-widget-id]')).toHaveLength(0);

      await act(async () => {
        vi.advanceTimersByTime(1 + 16);
      });
      expect(second.container.querySelectorAll('[data-widget-id]')).toHaveLength(1);
    });
  });

  describe('scheduleIdleStep', () => {
    it('runs the step in a later task using 16ms fallback timer', () => {
      vi.useFakeTimers();
      const step = vi.fn();
      scheduleIdleStep(step);
      expect(step).not.toHaveBeenCalled();
      vi.advanceTimersByTime(16);
      expect(step).toHaveBeenCalledTimes(1);
    });

    it('does not run a cancelled step', () => {
      vi.useFakeTimers();
      const step = vi.fn();
      const cancel = scheduleIdleStep(step);
      cancel();
      vi.advanceTimersByTime(100);
      expect(step).not.toHaveBeenCalled();
    });

    it('uses requestIdleCallback with 300ms timeout when available', () => {
      const ric = vi.fn().mockReturnValue(42);
      const cic = vi.fn();
      vi.stubGlobal('requestIdleCallback', ric);
      vi.stubGlobal('cancelIdleCallback', cic);
      const step = vi.fn();
      const cancel = scheduleIdleStep(step);
      expect(ric).toHaveBeenCalledWith(expect.any(Function), { timeout: 300 });
      cancel();
      expect(cic).toHaveBeenCalledWith(42);
    });
  });

  describe('4-screen layout guardrails', () => {
    const screenOf = (index: number, count = 2) => ({
      index,
      widgets: Array.from({ length: count }, (_, i) => ({
        widget_id: `s${index}-w${i}`,
        type: 'clock',
        origin: [i * 2, 0] as [number, number],
        dimensions: [2, 1] as [number, number],
      })),
    });

    const fourScreens: ScreensResponse = {
      current_screen: 0,
      interval_seconds: 30,
      screens: [screenOf(0, 2), screenOf(1, 2), screenOf(2, 2), screenOf(3, 2)],
    };

    it('renders exactly one #grid-canvas in the DOM', async () => {
      fakeIdleClock();
      stubScreensApi(fourScreens);
      useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 0, totalScreens: 4 } });
      render(<Carousel />);
      await act(async () => {});
      await runIdleSteps();

      const canvases = document.querySelectorAll('#grid-canvas');
      expect(canvases).toHaveLength(1);
      const canvas = gridCanvas();
      expect(canvas).not.toBeNull();
      expect(canvas?.querySelectorAll('[data-widget-id^="s0-"]')).toHaveLength(2);
    });

    it('renders parked panes with aria-hidden="true", visibility: hidden, and pointer-events: none', async () => {
      fakeIdleClock();
      stubScreensApi(fourScreens);
      useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 0, totalScreens: 4 } });
      render(<Carousel />);
      await act(async () => {});
      await runIdleSteps();

      const panes = Array.from(document.querySelectorAll<HTMLElement>('.grid-pane'));
      expect(panes).toHaveLength(4);

      // In panesFor(0, 4), screen 2 has offset === null (parked)
      const parkedPanes = panes.filter((pane) => pane.getAttribute('aria-hidden') === 'true');
      expect(parkedPanes).toHaveLength(1);

      const parked = itemAt(parkedPanes, 0);
      expect(parked.getAttribute('aria-hidden')).toBe('true');
      expect(parked.classList.contains('invisible')).toBe(true);
      expect(parked.classList.contains('[content-visibility:hidden]')).toBe(true);
      expect(parked.style.pointerEvents).toBe('none');
      expect(parked.style.transform).toBe('translate3d(200%, 0px, 0px)');
      expect(parked.style.left).toBe('');

      // Active panes (current and neighbors) do not have aria-hidden="true" or hidden visibility
      const activePanes = panes.filter((pane) => pane !== parked);
      expect(activePanes).toHaveLength(3);
      for (const active of activePanes) {
        expect(active.getAttribute('aria-hidden')).toBeNull();
        expect(active.classList.contains('invisible')).toBe(false);
        expect(active.classList.contains('[content-visibility:hidden]')).toBe(false);
        expect(active.style.pointerEvents).toBe('');
      }
    });

    it('provides isCurrentPane === false via PaneContext to a widget rendered inside a parked pane', async () => {
      fakeIdleClock();
      let capturedIsCurrent: boolean | null = null;
      let capturedPaneIndex: number | null = null;

      const ProbeWidget = () => {
        const { isCurrentPane, paneIndex } = useContext(PaneContext);
        capturedIsCurrent = isCurrentPane;
        capturedPaneIndex = paneIndex;
        return <div data-testid="parked-probe" data-is-current={String(isCurrentPane)} />;
      };

      (WIDGET_COMPONENTS as Record<string, unknown>)['pane-probe'] = ProbeWidget;

      const screensWithProbe: ScreensResponse = {
        current_screen: 0,
        interval_seconds: 30,
        screens: [
          screenOf(0, 1),
          screenOf(1, 1),
          {
            index: 2, // Parked pane
            widgets: [{ widget_id: 'probe-w', type: 'pane-probe', origin: [0, 0], dimensions: [1, 1] }],
          },
          screenOf(3, 1),
        ],
      };

      try {
        stubScreensApi(screensWithProbe);
        useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 0, totalScreens: 4 } });
        render(<Carousel />);
        await act(async () => {});
        await runIdleSteps();

        const probeEl = document.querySelector('[data-testid="parked-probe"]');
        expect(probeEl).not.toBeNull();
        expect(probeEl?.getAttribute('data-is-current')).toBe('false');
        expect(capturedIsCurrent).toBe(false);
        expect(capturedPaneIndex).toBe(2);
      } finally {
        delete (WIDGET_COMPONENTS as Record<string, unknown>)['pane-probe'];
      }
    });

    it('hydrates all neighbor pane widgets before any parked pane widget when stepping a fake clock', async () => {
      fakeIdleClock();
      stubScreensApi(fourScreens);
      useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 0, totalScreens: 4 } });
      render(<Carousel />);
      await act(async () => {});

      const getNeighborWidgetsCount = () => {
        const neighborPanes = Array.from(document.querySelectorAll<HTMLElement>('.grid-pane')).filter(
          (pane) => pane.id !== 'grid-canvas' && pane.getAttribute('aria-hidden') !== 'true',
        );
        return neighborPanes.flatMap((p) => Array.from(p.querySelectorAll('[data-widget-id]'))).length;
      };

      const getParkedWidgetsCount = () => {
        const parkedPanes = Array.from(document.querySelectorAll<HTMLElement>('.grid-pane[aria-hidden="true"]'));
        return parkedPanes.flatMap((p) => Array.from(p.querySelectorAll('[data-widget-id]'))).length;
      };

      // Initially, current pane has its 2 widgets, but neighbor and parked panes have 0 widgets hydrated
      expect(getNeighborWidgetsCount()).toBe(0);
      expect(getParkedWidgetsCount()).toBe(0);

      // Nothing off-screen hydrates before the boot settle window expires
      await act(async () => {
        vi.advanceTimersByTime(BOOT_SETTLE_MS - 1);
      });
      expect(getNeighborWidgetsCount()).toBe(0);
      expect(getParkedWidgetsCount()).toBe(0);

      // Once the boot settle window elapses, idle steps begin
      await act(async () => {
        vi.advanceTimersByTime(1);
      });

      // Step fake clock one idle tick (16ms) at a time:
      // The 4 neighbor widgets (2 in screen 1, 2 in screen 3) must hydrate one by one,
      // while parked pane widgets remain at 0 throughout.
      for (let i = 1; i <= 4; i++) {
        await act(async () => {
          vi.advanceTimersByTime(16);
        });
        expect(getNeighborWidgetsCount()).toBe(i);
        expect(getParkedWidgetsCount()).toBe(0);
      }

      // All 4 neighbor widgets are hydrated; parked pane still has 0 widgets
      expect(getNeighborWidgetsCount()).toBe(4);
      expect(getParkedWidgetsCount()).toBe(0);

      // The next idle step now hydrates the first parked widget
      await act(async () => {
        vi.advanceTimersByTime(16);
      });
      expect(getNeighborWidgetsCount()).toBe(4);
      expect(getParkedWidgetsCount()).toBe(1);

      // And the following step hydrates the second parked widget
      await act(async () => {
        vi.advanceTimersByTime(16);
      });
      expect(getNeighborWidgetsCount()).toBe(4);
      expect(getParkedWidgetsCount()).toBe(2);
    });

    it('preserves the exact same .grid-pane DOM element reference when a parked pane becomes a neighbor on swipe', async () => {
      fakeIdleClock();
      stubScreensApi(fourScreens);
      useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 0, totalScreens: 4 } });
      render(<Carousel />);
      await act(async () => {});
      await runIdleSteps();

      // At screen 0, screen 2 is parked (aria-hidden="true", translate3d(200%, 0, 0))
      const initialParkedPane = document.querySelector<HTMLElement>('.grid-pane[aria-hidden="true"]');
      expect(initialParkedPane).not.toBeNull();
      expect(initialParkedPane?.style.transform).toBe('translate3d(200%, 0px, 0px)');

      // Swipe to next screen (screen 1). Now screen 2 becomes the next neighbor (offset 1, translate3d(100%, 0, 0))
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: { type: 'hearth-swipe', direction: 'next' },
          }),
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });

      expect(useDisplayStore.getState().screen.currentScreen).toBe(1);

      // Screen 2 is now a neighbor at translate3d(100%, 0, 0)
      const newNeighborPane = document.querySelector<HTMLElement>('.grid-pane[style*="translate3d(100%"]');
      expect(newNeighborPane).not.toBeNull();
      expect(newNeighborPane?.getAttribute('aria-hidden')).toBeNull();

      // Crucial assertion: the DOM element reference must be identical
      expect(newNeighborPane).toBe(initialParkedPane);
    });

    it('preserves the exact same DOM node references in the exact same child order across swipes with zero DOM reordering', async () => {
      fakeIdleClock();
      stubScreensApi(fourScreens);
      useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 0, totalScreens: 4 } });
      render(<Carousel />);
      await act(async () => {});
      await runIdleSteps();

      const initialPanes = Array.from(document.querySelectorAll<HTMLElement>('.grid-pane'));
      expect(initialPanes).toHaveLength(4);

      // Swipe sequentially across all screens
      for (let nextScreen = 1; nextScreen <= 3; nextScreen++) {
        act(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              origin: window.location.origin,
              data: { type: 'hearth-swipe', direction: 'next' },
            }),
          );
        });
        await act(async () => {
          vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
        });
        expect(useDisplayStore.getState().screen.currentScreen).toBe(nextScreen);

        const currentPanes = Array.from(document.querySelectorAll<HTMLElement>('.grid-pane'));
        expect(currentPanes).toHaveLength(4);
        currentPanes.forEach((pane, idx) => {
          expect(pane).toBe(initialPanes[idx]);
        });
      }
    });
  });

  describe('ScreenIndicator pin toggle and rotation hold', () => {
    it('renders pin button and toggles pinned state on click, deferring server rotation until unpinned', async () => {
      fakeIdleClock();
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});

      const pinBtn = document.querySelector<HTMLButtonElement>('.screen-indicator-pin');
      expect(pinBtn).not.toBeNull();
      expect(pinBtn?.getAttribute('aria-label')).toBe('Pin current screen');
      expect(pinBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(pinBtn?.getAttribute('data-pinned')).toBe('false');
      expect(pinBtn?.classList.contains('active')).toBe(false);

      // Pin the carousel
      act(() => {
        pinBtn?.click();
      });

      expect(pinBtn?.getAttribute('aria-label')).toBe('Unpin screen rotation');
      expect(pinBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(pinBtn?.getAttribute('data-pinned')).toBe('true');
      expect(pinBtn?.classList.contains('active')).toBe(true);

      // Server rotates to screen 2 while pinned
      act(() => {
        useDisplayStore.setState({ screen: { ...useDisplayStore.getState().screen, currentScreen: 2 } });
      });

      // Still on screen 1 after advance
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
      const activeDot1 = document.querySelector<HTMLButtonElement>('.screen-indicator-dot.active');
      expect(Number(activeDot1?.dataset.screenIndex)).toBe(1);

      // Unpin the carousel
      act(() => {
        pinBtn?.click();
      });

      expect(pinBtn?.getAttribute('aria-label')).toBe('Pin current screen');
      expect(pinBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(pinBtn?.getAttribute('data-pinned')).toBe('false');
      expect(pinBtn?.classList.contains('active')).toBe(false);

      // Settle fallback timer advances to queued screen 2
      await act(async () => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
      });
      const activeDot2 = document.querySelector<HTMLButtonElement>('.screen-indicator-dot.active');
      expect(Number(activeDot2?.dataset.screenIndex)).toBe(2);
    });

    it('enforces 800x480 zero-overflow bounds and touch target classes for .screen-indicator-pin', async () => {
      fakeIdleClock();
      stubScreensApi(screens);
      render(<Carousel />);
      await act(async () => {});

      const pinBtn = document.querySelector<HTMLButtonElement>('.screen-indicator-pin');
      expect(pinBtn).not.toBeNull();
      expect(pinBtn?.className).toContain('min-w-9');
      expect(pinBtn?.className).toContain('h-full');
      expect(pinBtn?.getAttribute('data-touch-target')).toBe('true');
      expect(pinBtn?.getAttribute('aria-pressed')).toBe('false');

      act(() => {
        pinBtn?.click();
      });
      expect(pinBtn?.getAttribute('aria-pressed')).toBe('true');
    });

    it('settles two-screen ScreenIndicator prev pill swipe with translate3d(1000px,0,0)', async () => {
      vi.useFakeTimers();
      const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
      try {
        const twoScreens: ScreensResponse = {
          current_screen: 0,
          interval_seconds: 30,
          screens: [itemAt(layout, 0), itemAt(layout, 1)],
        };
        stubScreensApi(twoScreens);
        useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 0, totalScreens: 2 } });
        render(<Carousel />);
        await act(async () => {});

        const indicator = document.querySelector<HTMLElement>('#screen-indicator');
        expect(indicator).not.toBeNull();

        // Swipe pill from x=440 to x=500 (60px right drag => 'prev' swipe)
        act(() => {
          const down = new Event('pointerdown', { bubbles: true, cancelable: true });
          Object.assign(down, { clientX: 440, clientY: 100, pointerId: 1, isPrimary: true });
          indicator?.dispatchEvent(down);

          const up = new Event('pointerup', { bubbles: true, cancelable: true });
          Object.assign(up, { clientX: 500, clientY: 100, pointerId: 1, isPrimary: true });
          indicator?.dispatchEvent(up);
        });

        const track = document.querySelector<HTMLElement>('.carousel-track');
        expect(track?.style.transform).toBe('translate3d(1000px, 0px, 0px)');

        act(() => {
          const event = new Event('transitionend');
          Object.assign(event, { propertyName: 'transform' });
          track?.dispatchEvent(event);
        });
        await act(async () => {
          vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
        });
        expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
      } finally {
        clientWidth.mockRestore();
      }
    });

    it('mounts only 2 panes without cloning and preserves DOM nodes across bidirectional 2-screen swipes', async () => {
      vi.useFakeTimers();
      const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
      try {
        const twoScreens: ScreensResponse = {
          current_screen: 0,
          interval_seconds: 30,
          screens: [itemAt(layout, 0), itemAt(layout, 1)],
        };
        stubScreensApi(twoScreens);
        useDisplayStore.setState({ screen: { ...initial.screen, currentScreen: 0, totalScreens: 2 } });
        render(<Carousel />);
        await act(async () => {});

        const initialPanes = Array.from(document.querySelectorAll<HTMLElement>('.grid-pane'));
        expect(initialPanes).toHaveLength(2);
        const [pane0, pane1] = initialPanes;
        expect(pane0?.style.transform).toBe('translate3d(0%, 0px, 0px)');
        expect(pane1?.style.transform).toBe('translate3d(100%, 0px, 0px)');

        // Swipe prev (rightward): inactive pane moves to -100% before settle, no third pane mounted.
        act(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              origin: window.location.origin,
              data: { type: 'hearth-swipe', direction: 'prev' },
            }),
          );
        });
        expect(document.querySelectorAll('.grid-pane')).toHaveLength(2);
        expect(pane1?.style.transform).toBe('translate3d(-100%, 0px, 0px)');

        await act(async () => {
          vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
        });
        expect(useDisplayStore.getState().screen.currentScreen).toBe(1);
        const afterPrevPanes = Array.from(document.querySelectorAll<HTMLElement>('.grid-pane'));
        expect(afterPrevPanes).toHaveLength(2);
        expect(afterPrevPanes[0]).toBe(pane0);
        expect(afterPrevPanes[1]).toBe(pane1);
        expect(pane0?.style.transform).toBe('translate3d(100%, 0px, 0px)');
        expect(pane1?.style.transform).toBe('translate3d(0%, 0px, 0px)');

        // Swipe next back to screen 0: pane0 stays at +100%, no clone or remount.
        act(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              origin: window.location.origin,
              data: { type: 'hearth-swipe', direction: 'next' },
            }),
          );
        });
        expect(pane0?.style.transform).toBe('translate3d(100%, 0px, 0px)');
        await act(async () => {
          vi.advanceTimersByTime(SETTLE_FALLBACK_MS);
        });
        expect(useDisplayStore.getState().screen.currentScreen).toBe(0);
        expect(Array.from(document.querySelectorAll<HTMLElement>('.grid-pane'))).toEqual([pane0, pane1]);
      } finally {
        clientWidth.mockRestore();
      }
    });
  });

  it('memoizes PaneContext value and propagates deferred isCurrentPane updates', () => {
    const seenValues: { isCurrentPane: boolean; paneIndex: number }[] = [];
    const Probe = () => {
      const ctx = useContext(PaneContext);
      seenValues.push(ctx);
      return null;
    };
    (WIDGET_COMPONENTS as Record<string, unknown>)['pane-defer-probe'] = Probe;
    useDisplayStore.setState({
      widgets: {
        ...useDisplayStore.getState().widgets,
        'probe-1': {
          meta: {
            type: 'pane-defer-probe',
            origin: [0, 0],
            dimensions: [1, 1],
            config: {},
            assets_base: '',
          },
          data: {},
          state: 'healthy',
          timestamp: '2026-10-31T12:00:00Z',
        },
      },
    });
    try {
      const placements = [{ widget_id: 'probe-1', type: 'pane-defer-probe', origin: [0, 0] as [number, number], dimensions: [1, 1] as [number, number] }];
      const commits: { hasCanvas: boolean; isCurrentPane: boolean | undefined }[] = [];
      let containerRef: HTMLElement | null = null;
      const onRender = () => {
        if (!containerRef) return;
        commits.push({
          hasCanvas: Boolean(containerRef.querySelector('#grid-canvas')),
          isCurrentPane: seenValues.at(-1)?.isCurrentPane,
        });
      };
      const renderScreen = (offset: -1 | 0 | 1 | null) => (
        <Profiler id="pane-defer-screen" onRender={onRender}>
          <Screen index={0} offset={offset} placements={placements} ready={true} />
        </Profiler>
      );

      const { rerender, container } = render(renderScreen(0));
      containerRef = container;
      expect(seenValues.at(-1)).toEqual({ isCurrentPane: true, paneIndex: 0 });
      expect(container.querySelector('#grid-canvas')).not.toBeNull();

      // Demote to non-current offset 1
      act(() => {
        rerender(renderScreen(1));
      });
      expect(container.querySelector('#grid-canvas')).toBeNull();
      expect(seenValues.at(-1)).toEqual({ isCurrentPane: false, paneIndex: 0 });
      const nonCurrentRef = seenValues.at(-1);

      // Non-current offset change keeps PaneContext reference stable
      rerender(renderScreen(-1));
      expect(seenValues.at(-1)).toBe(nonCurrentRef);
      expect(container.querySelector('#grid-canvas')).toBeNull();

      // Promoting back to current commits id="grid-canvas" urgently while PaneContext stays false,
      // then delivers isCurrentPane: true in the subsequent deferred commit.
      commits.length = 0;
      act(() => {
        rerender(renderScreen(0));
      });
      const urgentIdx = commits.findIndex((c) => c.hasCanvas && c.isCurrentPane === false);
      const deferredIdx = commits.findIndex((c) => c.hasCanvas && c.isCurrentPane === true);
      expect(urgentIdx).toBeGreaterThanOrEqual(0);
      expect(deferredIdx).toBeGreaterThan(urgentIdx);
      expect(container.querySelector('#grid-canvas')).not.toBeNull();
      expect(seenValues.at(-1)).toEqual({ isCurrentPane: true, paneIndex: 0 });
    } finally {
      delete (WIDGET_COMPONENTS as Record<string, unknown>)['pane-defer-probe'];
    }
  });

  it('applies strict containment on .grid-pane', () => {
    const { container } = render(<Screen index={0} offset={0} placements={[]} ready={true} />);
    const pane = container.querySelector('.grid-pane');
    expect(pane).not.toBeNull();
    expect(pane?.classList.contains('[contain:strict]')).toBe(true);
  });
});
