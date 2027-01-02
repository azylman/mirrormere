import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { withNodeParam } from '../node';
import { useDisplayStore } from '../store';
import type { WidgetPlacement } from '../sse/types';
import { CarouselController, neighbourOf, type CarouselHost } from './controller';
import { Screen } from './Screen';
import { ScreenIndicator } from './ScreenIndicator';

const NO_PLACEMENTS: readonly WidgetPlacement[] = [];

export interface Pane {
  index: number;
  offset: -1 | 0 | 1 | null;
}

/**
 * The panes mounted around `shown` in stable `0..total-1` order:
 * - For 1 screen: only the current pane (`offset: 0`).
 * - For 2 screens: current (`offset: 0`) and the single inactive screen (`offset: 1` by default,
 *   repositioned to `-100%` by the controller during rightward/`prev` swipes) without cloning.
 * - For 3+ screens: previous (`-1`), current (`0`), next (`1`), and parked (`null`).
 */
export function panesFor(shown: number, total: number): Pane[] {
  if (total <= 1) return [{ index: shown, offset: 0 }];
  if (total === 2) {
    const panes: Pane[] = [];
    for (let i = 0; i < total; i++) {
      panes.push({
        index: i,
        offset: i === shown ? 0 : 1,
      });
    }
    return panes;
  }
  const prev = neighbourOf(shown, total, 'prev');
  const next = neighbourOf(shown, total, 'next');
  const panes: Pane[] = [];
  for (let i = 0; i < total; i++) {
    panes.push({
      index: i,
      offset: i === shown ? 0 : i === prev ? -1 : i === next ? 1 : null,
    });
  }
  return panes;
}

/**
 * Keys panes by screen index, so every screen keeps its DOM node and mounted widgets across swipes.
 */
export function paneKey(pane: Pane): string {
  return String(pane.index);
}

export const SCREEN_SELECT_DEBOUNCE_MS = 200;

let pendingSelectTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSelectOrigin: number | null = null;
let selectGeneration = 0;

function cancelPendingSelect(): void {
  if (pendingSelectTimer !== null) {
    clearTimeout(pendingSelectTimer);
    pendingSelectTimer = null;
  }
  pendingSelectOrigin = null;
  selectGeneration += 1;
}

/**
 * Tells the server which screen the user picked. The store takes the pick up front, so
 * the carousel and the store agree, while the POST is debounced by 200 ms so it never
 * runs inside the settle frame and rapid swipes collapse into one request. A failed
 * select puts the previous screen back, and the store subscriber slides the carousel
 * back to it.
 */
function selectScreen(index: number): void {
  const store = useDisplayStore.getState();
  if (pendingSelectOrigin === null) {
    pendingSelectOrigin = store.screen.currentScreen;
  }
  const previous = pendingSelectOrigin;
  if (pendingSelectTimer !== null) {
    clearTimeout(pendingSelectTimer);
  }
  const generation = ++selectGeneration;
  store.setCurrentScreen(index);

  pendingSelectTimer = setTimeout(() => {
    pendingSelectTimer = null;
    pendingSelectOrigin = null;
    fetch(withNodeParam('api/screen/select'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ screen_index: index }),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`screen select: HTTP ${res.status}`);
      })
      .catch((err: unknown) => {
        if (generation !== selectGeneration) return;
        const s = useDisplayStore.getState();
        // Revert only when nothing newer happened (a rotate or another pick moves currentScreen).
        if (s.screen.currentScreen === index) s.setCurrentScreen(previous < s.screen.totalScreens ? previous : 0);
        console.error('[mirrormere] screen select failed:', err);
      });
  }, SCREEN_SELECT_DEBOUNCE_MS);
}

export interface CarouselProps {
  hidden?: boolean;
}

/**
 * Three screen panes side by side (previous, current, next) in a track that follows
 * the finger. The current pane owns #grid-canvas. React renders panes only when the
 * shown screen or the layout changes; gestures and settles never go through React.
 */
export function Carousel({ hidden }: CarouselProps = {}) {
  const total = useDisplayStore((s) => s.screen.totalScreens);
  const layout = useDisplayStore((s) => s.layout);
  const layoutVersion = useDisplayStore((s) => s.layoutVersion);
  const paused = useDisplayStore((s) => s.carousel.paused);
  const videoMode = useDisplayStore(
    (s) => s.video.mode === 'video',
  );
  const isHidden = hidden ?? videoMode;
  const [shown, setShown] = useState(() => useDisplayStore.getState().screen.currentScreen);
  const [pinned, setPinned] = useState(false);
  // The screen React rendered. The controller starts from this, not from the store: a hydration
  // batch can move the store between this render and the effect that builds the controller.
  const shownRef = useRef(shown);

  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<CarouselController | null>(null);

  useEffect(() => {
    useDisplayStore.getState().loadScreens().catch((err: unknown) => {
      console.warn('[mirrormere] screen layout load failed:', err);
    });
  }, [layoutVersion]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return;
    const host: CarouselHost = { commit: setShown, select: selectScreen };
    const controller = new CarouselController({
      viewport,
      track,
      host,
      initial: shownRef.current,
    });
    controllerRef.current = controller;
    controller.attach();
    // The store moved after the first render: show its screen now, since the subscriber
    // attached above only hears later changes.
    const storeScreen = useDisplayStore.getState().screen.currentScreen;
    if (storeScreen !== shownRef.current) controller.requestShow(storeScreen);

    return () => {
      controller.dispose();
      controllerRef.current = null;
      cancelPendingSelect();
    };
  }, []);

  // Runs before paint, in the same commit that moved the panes: the track returns to
  // rest with the new current pane already in place, so nothing flashes.
  useLayoutEffect(() => {
    shownRef.current = shown;
    controllerRef.current?.rendered(shown);
  }, [shown]);

  const placementsByIndex = new Map<number, readonly WidgetPlacement[]>();
  for (const screen of layout) placementsByIndex.set(screen.index, screen.widgets);

  const panes = panesFor(shown, total);
  const ready = layout.length > 0;

  return (
    <>
      <div
        ref={viewportRef}
        className={isHidden ? 'carousel-viewport is-hidden relative hidden min-h-0 w-full flex-1 overflow-clip' : 'carousel-viewport relative min-h-0 w-full flex-1 overflow-clip'}
        style={isHidden ? { display: 'none' } : undefined}
      >
        <div ref={trackRef} className="carousel-track absolute inset-0 touch-pan-y will-change-transform motion-reduce:animate-none motion-reduce:transition-none [[data-motion=reduced]_&]:animate-none [[data-motion=reduced]_&]:transition-none">
          {panes.map((pane) => (
            <Screen
              key={paneKey(pane)}
              index={pane.index}
              offset={pane.offset}
              placements={placementsByIndex.get(pane.index) ?? NO_PLACEMENTS}
              ready={ready}
            />
          ))}
        </div>
      </div>
      <ScreenIndicator
        total={total}
        active={shown}
        hidden={paused || isHidden}
        pinned={pinned}
        onSelect={(index) => controllerRef.current?.goTo(index)}
        onSwipe={(direction) => {
          const controller = controllerRef.current;
          if (controller) controller.goTo(neighbourOf(controller.current, total, direction), direction);
        }}
        onTogglePin={() => {
          const next = !pinned;
          setPinned(next);
          controllerRef.current?.setPinned(next);
        }}
      />
    </>
  );
}
