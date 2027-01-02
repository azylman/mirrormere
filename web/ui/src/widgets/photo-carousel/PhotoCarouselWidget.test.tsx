import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, act } from '@testing-library/react';
import {
  PhotoCarouselWidget,
  getSizedPhotoURL,
  getBackdropPhotoURL,
  parsePhotoCarouselData,
  getPhotoItemKey,
  selectNextPhotoIndex,
  selectPrevPhotoIndex,
  selectPreloadPhotoIndices,
  photoDeckStateById,
  isPortraitPhoto,
  isWideContainer,
  selectCompanionPortraitIndex,
  isVideoPhoto,
  isGifPhoto,
  getVideoStreamURL,
} from './PhotoCarouselWidget';
import { useDisplayStore } from '../../store';
import { PaneContext } from '../../carousel/PaneContext';
import type { PhotoItem } from './photoCarouselHelpers';
import { renderWidget, seedWidget, widgetMeta } from '../../test-utils/widget';
import { endAnimation } from '../../perf/animating';
import { itemAt } from '../../test-utils/lookup';
import { stubResizeObserver } from '../../test-utils/resizeObserver';
import { stubDeferredImage, type DeferredImageStub } from '../../test-utils/mediaFakes';

const WIDGET_ID = 'w-photo-1';
const URL_P1 = 'https://example.com/p1.jpg';
const URL_P2 = 'https://example.com/p2.jpg';
const URL_P3 = 'https://example.com/p3.jpg';

function setWidgetPhotos(photos: PhotoItem[], cycleSeconds?: number, config: Record<string, unknown> = {}) {
  seedWidget(WIDGET_ID, widgetMeta('photo-carousel', config), {
    photos,
    ...(cycleSeconds !== undefined ? { cycle_interval_seconds: cycleSeconds } : {}),
  });
}

function photoPane(isCurrentPane: boolean, paneIndex = 0) {
  return <PaneContext.Provider value={{ isCurrentPane, paneIndex }}><PhotoCarouselWidget id={WIDGET_ID} type="photo-carousel" /></PaneContext.Provider>;
}

async function resolveAndExpectNext(container: HTMLElement, imgStub: DeferredImageStub, expectedSrc: string, commit = true) {
  expect(imgStub.resolvers.length).toBeGreaterThanOrEqual(1);
  act(() => { imgStub.resolveAll(); });
  await vi.waitFor(() => {
    expect(container.querySelector('.photo-layer.photo-next')?.getAttribute('src')).toBe(expectedSrc);
  });
  if (commit) {
    act(() => { vi.advanceTimersByTime(850); });
  }
}

function mockHitTargetRect(root: Element) {
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200, x: 0, y: 0, toJSON: () => {},
  });
}

describe('PhotoCarouselWidget helpers', () => {
  describe('parsePhotoCarouselData', () => {
    const data = { photos: [{ url: 'https://example.com/1.jpg' }], cycle_interval_seconds: 45 };
    it.each([null, undefined, 123, 'not-json'])('returns empty object for invalid input %p', (input) => {
      expect(parsePhotoCarouselData(input)).toEqual({});
    });
    it.each([data, JSON.stringify(data), JSON.stringify(JSON.stringify(data))])('parses valid input', (input) => {
      expect(parsePhotoCarouselData(input)).toEqual(data);
    });
  });

  describe('URL builders', () => {
    it.each([
      { raw: '', isGif: false, want: '' },
      { raw: undefined, isGif: false, want: '' },
      { raw: 'https://example.com/photo.jpg', isGif: false, want: 'https://example.com/photo.jpg=w96-h54-c' },
      { raw: 'https://example.com/anim.gif', isGif: true, want: 'https://example.com/anim.gif=w96-h54-c-k' },
    ])('getBackdropPhotoURL($raw, $isGif)', ({ raw, isGif, want }) => {
      expect(getBackdropPhotoURL(raw, isGif)).toBe(want);
    });

    it.each([
      { raw: '', size: { width: 800, height: 600 }, args: [] as const, want: '' },
      { raw: undefined, size: undefined, args: [] as const, want: '' },
      { raw: 'https://example.com/pic.jpg', size: { width: 400, height: 300 }, args: [] as const, want: 'https://example.com/pic.jpg=w400-h300' },
      { raw: 'https://example.com/pic.jpg', size: { width: 0, height: 0 }, args: [] as const, want: 'https://example.com/pic.jpg=w1024-h768' },
      { raw: 'https://example.com/pic.jpg', size: { width: 2500, height: 1500 }, args: [] as const, want: 'https://example.com/pic.jpg=w2500-h1500' },
      { raw: 'https://example.com/video.jpg', size: { width: 800, height: 600 }, args: [true] as const, want: 'https://example.com/video.jpg=w800-h600-no' },
      { raw: 'https://example.com/anim.gif', size: { width: 800, height: 600 }, args: [false, true] as const, want: 'https://example.com/anim.gif=w800-h600-k' },
      { raw: 'https://example.com/pic.jpg', size: { width: 800, height: 600 }, args: [false, false, true] as const, want: 'https://example.com/pic.jpg=w800-h600-p' },
      { raw: 'https://example.com/video.jpg', size: { width: 800, height: 600 }, args: [true, false, true] as const, want: 'https://example.com/video.jpg=w800-h600-p-no' },
      { raw: 'https://example.com/anim.gif', size: { width: 800, height: 600 }, args: [false, true, true] as const, want: 'https://example.com/anim.gif=w800-h600-p-k' },
    ])('getSizedPhotoURL -> $want', ({ raw, size, args, want }) => {
      const originalDpr = window.devicePixelRatio;
      window.devicePixelRatio = 2;
      try {
        const url = getSizedPhotoURL(raw, size, ...args);
        expect(url).toBe(want);
        expect(url).not.toContain('-c');
      } finally {
        window.devicePixelRatio = originalDpr;
      }
    });

    it.each([
      { item: undefined, v: false, g: false },
      { item: {}, v: false, g: false },
      { item: { media_type: 'photo' }, v: false, g: false },
      { item: { media_type: 'video' }, v: true, g: false },
      { item: { media_type: 'gif' }, v: false, g: true },
    ])('detects media_type for %j', ({ item, v, g }) => {
      expect(isVideoPhoto(item)).toBe(v);
      expect(isGifPhoto(item)).toBe(g);
    });

    it.each([
      ['', 0, ''],
      [undefined, 0, ''],
      ['https://example.com/vid', 0, 'https://example.com/vid=m22'],
      ['https://example.com/vid', 1, 'https://example.com/vid=m18'],
      ['https://example.com/vid', 2, 'https://example.com/vid=dv'],
      ['https://example.com/vid', 5, 'https://example.com/vid=dv'],
    ])('getVideoStreamURL(%p, %p) -> %p', (url, attempt, want) => {
      expect(getVideoStreamURL(url, attempt)).toBe(want);
    });
  });

  describe('deck selection & aspect helpers', () => {
    const photos = [{ id: '1', url: URL_P1 }, { id: '2', url: URL_P2 }, { id: '3', url: URL_P3 }];

    it.each([
      { item: { url: 'https://example.com/a.jpg' }, idx: undefined, want: 'https://example.com/a.jpg' },
      { item: { URL: 'https://example.com/b.jpg' }, idx: undefined, want: 'https://example.com/b.jpg' },
      { item: { url: 'https://example.com/c.jpg', id: 'id-c' }, idx: undefined, want: 'https://example.com/c.jpg' },
      { item: { id: 'photo-123' }, idx: undefined, want: 'photo-123' },
      { item: { id: 'photo-456', url: '' }, idx: undefined, want: 'photo-456' },
      { item: {}, idx: 5, want: '5' },
      { item: undefined, idx: 2, want: '2' },
      { item: undefined, idx: undefined, want: '' },
    ])('getPhotoItemKey -> $want', ({ item, idx, want }) => {
      expect(getPhotoItemKey(item, idx)).toBe(want);
    });

    it('selectNextPhotoIndex picks unseen photos, skips seen, and resets when exhausted', () => {
      expect(selectNextPhotoIndex([], 0, new Set())).toBe(0);
      expect(selectNextPhotoIndex([photos[0]!], 0, new Set([URL_P1]))).toBe(0);
      expect(selectNextPhotoIndex(photos, 0, new Set([URL_P1]))).toBe(1);
      expect(selectNextPhotoIndex(photos, 0, new Set([URL_P1, URL_P2]))).toBe(2);
      const allSeen = new Set([URL_P1, URL_P2, URL_P3]);
      expect(selectNextPhotoIndex(photos, 2, allSeen)).toBe(0);
      expect(allSeen.size).toBe(0);
    });

    it('selectPrevPhotoIndex steps backward and wraps cleanly', () => {
      expect(selectPrevPhotoIndex([], 0)).toBe(0);
      expect(selectPrevPhotoIndex([photos[0]!], 0)).toBe(0);
      expect(selectPrevPhotoIndex(photos, 2)).toBe(1);
      expect(selectPrevPhotoIndex(photos, 1)).toBe(0);
      expect(selectPrevPhotoIndex(photos, 0)).toBe(2);
      expect(selectPrevPhotoIndex(photos, -1)).toBe(1);
      expect(selectPrevPhotoIndex(photos, 5)).toBe(1);
    });

    it('selectPreloadPhotoIndices skips empty URLs and includes previous photo', () => {
      const list = Array.from({ length: 12 }, (_, i) => ({
        id: String(i + 1),
        url: i === 2 ? '' : `https://example.com/${i + 1}.jpg`,
      }));
      expect(selectPreloadPhotoIndices([], 0)).toEqual([]);
      expect(selectPreloadPhotoIndices([{ id: '1', url: URL_P1 }], 0)).toEqual([]);
      expect(selectPreloadPhotoIndices(list, 0, undefined, 0)).toEqual([]);
      expect(selectPreloadPhotoIndices(list, 0, new Set(), 4)).toEqual([1, 3, 4, 5, 11]);
    });

    it.each([
      { item: undefined, want: false },
      { item: { url: URL_P1 }, want: false },
      { item: { url: URL_P1, aspect_ratio: 0.75 }, want: true },
      { item: { url: URL_P1, aspect_ratio: 0.94 }, want: true },
      { item: { url: URL_P1, aspect_ratio: 0.95 }, want: false },
      { item: { url: URL_P1, aspect_ratio: 1.33 }, want: false },
      { item: { url: URL_P1, width: 900, height: 1200 }, want: true },
      { item: { url: URL_P1, width: 1200, height: 900 }, want: false },
    ])('isPortraitPhoto(%j) -> $want', ({ item, want }) => {
      expect(isPortraitPhoto(item)).toBe(want);
    });

    it.each([
      [{ width: 0, height: 0 }, true],
      [{ width: 1150, height: 1000 }, true],
      [{ width: 1600, height: 900 }, true],
      [{ width: 1000, height: 1000 }, false],
      [{ width: 600, height: 800 }, false],
    ])('isWideContainer(%j) -> %s', (size, want) => {
      expect(isWideContainer(size)).toBe(want);
    });

    it('selectCompanionPortraitIndex picks next unseen portrait and wraps when all seen', () => {
      const deck = [
        { id: '1', url: URL_P1, aspect_ratio: 0.75 },
        { id: '2', url: 'https://example.com/l1.jpg', aspect_ratio: 1.33 },
        { id: '3', url: URL_P2, aspect_ratio: 0.8 },
        { id: '4', url: URL_P3, width: 800, height: 1200 },
      ];
      expect(selectCompanionPortraitIndex(deck, 1, new Set())).toBeNull();
      expect(selectCompanionPortraitIndex(deck, 0, new Set())).toBe(2);
      expect(selectCompanionPortraitIndex(deck, 0, new Set([URL_P2]))).toBe(3);
      expect(selectCompanionPortraitIndex(deck, 0, new Set([URL_P2, URL_P3]))).toBe(2);
    });
  });
});

describe('PhotoCarouselWidget component', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    photoDeckStateById.clear();
    delete document.body.dataset.animating;
  });

  afterEach(() => {
    vi.clearAllTimers();
    while (document.body.dataset.animating === '1') endAnimation();
    delete document.body.dataset.animating;
  });

  it('renders loading, empty, and cover viewport states without duplicate data-widget-id', () => {
    useDisplayStore.setState({ widgets: { [WIDGET_ID]: { meta: undefined, data: undefined, state: 'loading', timestamp: '' } } });
    const { container, rerender } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    expect(container.querySelector('.photo-loading')?.textContent).toContain('Loading photos...');

    seedWidget(WIDGET_ID, widgetMeta('photo-carousel', {}), {}, 'healthy');
    rerender(photoPane(true));
    expect(container.querySelector('.photo-loading')?.textContent).toContain('Loading photos...');

    seedWidget(WIDGET_ID, widgetMeta('photo-carousel', {}), { photos: [] });
    rerender(photoPane(true));
    expect(container.querySelector('.photo-empty .empty-title')?.textContent).toBe('No photos in shared album');
    expect(container.querySelector('.photo-empty .empty-icon svg')).not.toBeNull();

    setWidgetPhotos([{ url: URL_P1 }, { url: URL_P2 }], 10);
    rerender(photoPane(true));
    const root = container.querySelector('.widget-photo-carousel');
    expect(root?.getAttribute('data-fit')).toBe('cover');
    expect(root?.getAttribute('data-widget-id')).toBeNull();
    expect(root?.getAttribute('data-has-backdrop')).toBe('false');
    expect(root?.classList.contains('dither')).toBe(true);
    expect(container.querySelector('.photo-viewport')?.classList.contains('dither')).toBe(true);
    expect(container.querySelector('.photo-backdrop-current')?.getAttribute('src')).toBe(`${URL_P1}=w96-h54-c`);
    const currentFg = container.querySelector('.photo-layer.photo-current');
    expect(currentFg?.getAttribute('src')).toBe(`${URL_P1}=w1024-h768-p`);
    expect(currentFg?.getAttribute('data-slide-fit')).toBe('cover');
    expect(currentFg?.classList.contains('dither')).toBe(true);
  });

  it('cycles automatically with decode preloading, 30s default interval, dither, and data-animating lifecycle', async () => {
    const imgStub = stubDeferredImage();
    setWidgetPhotos([{ url: URL_P1 }, { url: URL_P2 }], undefined);
    const { container, unmount } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    const currentFg = container.querySelector('.photo-layer.photo-current') as HTMLImageElement;

    act(() => { vi.advanceTimersByTime(15000); });
    expect(imgStub.latest).toBeNull();
    expect(document.body.dataset.animating).toBeUndefined();

    act(() => { vi.advanceTimersByTime(15000); });
    expect(imgStub.latest).not.toBeNull();
    expect(container.querySelector('.photo-layer.photo-next')?.getAttribute('src')).toBeNull();
    expect(document.body.dataset.animating).toBeUndefined();

    await resolveAndExpectNext(container, imgStub, `${URL_P2}=w1024-h768-p`, false);
    const nextFg = container.querySelector('.photo-layer.photo-next') as HTMLImageElement;
    expect(nextFg.classList.contains('dither')).toBe(true);
    expect(nextFg.style.opacity).toBe('1');
    expect(currentFg.style.opacity).toBe('0');
    expect(document.body.dataset.animating).toBe('1');

    act(() => { vi.advanceTimersByTime(850); });
    expect(currentFg.getAttribute('src')).toBe(`${URL_P2}=w1024-h768-p`);
    expect(currentFg.style.opacity).toBe('1');
    expect(nextFg.getAttribute('src')).toBeNull();
    expect(document.body.dataset.animating).toBe('0');

    // Unmount mid-crossfade resets data-animating to 0.
    imgStub.clear();
    act(() => { vi.advanceTimersByTime(30000); });
    await resolveAndExpectNext(container, imgStub, `${URL_P1}=w1024-h768-p`, false);
    expect(document.body.dataset.animating).toBe('1');
    unmount();
    expect(document.body.dataset.animating).toBe('0');
  });

  it('advances on tap, commits in-flight crossfade on early tap, and resets data-animating', async () => {
    const imgStub = stubDeferredImage();
    setWidgetPhotos([{ url: URL_P1 }, { url: URL_P2 }, { url: URL_P3 }], 15);
    const { container } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    const root = container.querySelector('.photo-stage-hit-target')!;

    act(() => { fireEvent.click(root); });
    await resolveAndExpectNext(container, imgStub, `${URL_P2}=w1024-h768-p`, false);
    expect(document.body.dataset.animating).toBe('1');

    // Early tap mid-crossfade commits p2 immediately and kicks off p3.
    act(() => { fireEvent.click(root); });
    expect(document.body.dataset.animating).toBe('0');
    await resolveAndExpectNext(container, imgStub, `${URL_P3}=w1024-h768-p`, false);
    expect(document.body.dataset.animating).toBe('1');

    act(() => { vi.advanceTimersByTime(850); });
    expect(container.querySelector('.photo-layer.photo-current')?.getAttribute('src')).toBe(`${URL_P3}=w1024-h768-p`);
    expect(document.body.dataset.animating).toBe('0');
  });

  it('pauses cycle timer off-pane and stops crossfade immediately on entering video mode', async () => {
    const imgStub = stubDeferredImage();
    setWidgetPhotos([{ url: URL_P1 }, { url: URL_P2 }, { url: URL_P3 }], 10);
    const { container, rerender } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel', { pane: { isCurrentPane: false } });
    act(() => { vi.advanceTimersByTime(30000); });
    expect(container.querySelector('.photo-layer.photo-current')?.getAttribute('src')).toContain('p1.jpg');

    rerender(photoPane(true));
    act(() => { vi.advanceTimersByTime(10000); });
    await resolveAndExpectNext(container, imgStub, `${URL_P2}=w1024-h768-p`, false);
    expect(document.body.dataset.animating).toBe('1');

    act(() => { useDisplayStore.setState({ video: { mode: 'video', primary: { id: 'cam', stream_url: 'http://cam/mjpeg', type: 'mjpeg' }, pip: null } }); });
    expect(document.body.dataset.animating).toBe('0');
    imgStub.clear();
    act(() => { vi.advanceTimersByTime(30000); });
    expect(imgStub.latest).toBeNull();
    expect(document.body.dataset.animating).toBe('0');
  });

  it('sizes via ResizeObserver without getBoundingClientRect and defers/latches PhotoPreloadPool', () => {
    const ro = stubResizeObserver();
    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    setWidgetPhotos([
      { id: '1', url: URL_P1, aspect_ratio: 0.97 },
      { id: '2', url: URL_P2, aspect_ratio: 0.97 },
      { id: '3', url: URL_P3, aspect_ratio: 0.97 },
    ], 10);

    const { container, rerender } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel', { pane: { isCurrentPane: false, paneIndex: 1 } });
    expect(rectSpy).not.toHaveBeenCalled();
    const fg = container.querySelector('.photo-layer.photo-current') as HTMLImageElement;
    const backdrop = container.querySelector('.photo-backdrop-current') as HTMLImageElement;
    expect(fg.getAttribute('src')).toBeNull();
    expect(container.querySelector('.photo-preload-pool')).toBeNull();

    act(() => { ro.resize(687, 708); });
    expect(fg.getAttribute('src')).toBe(`${URL_P1}=w687-h708-p`);
    expect(fg.getAttribute('loading')).toBe('lazy');
    expect(fg.getAttribute('decoding')).toBe('async');
    expect(fg.getAttribute('fetchpriority')).toBe('low');
    expect(backdrop.getAttribute('loading')).toBe('lazy');
    expect(backdrop.getAttribute('fetchpriority')).toBe('low');

    // Quick swipe cancels preload pool before 4s settle delay.
    rerender(photoPane(true, 1));
    expect(fg.getAttribute('loading')).toBe('eager');
    expect(fg.getAttribute('fetchpriority')).toBeNull();
    act(() => { vi.advanceTimersByTime(3999); });
    expect(container.querySelector('.photo-preload-pool')).toBeNull();
    rerender(photoPane(false, 1));
    act(() => { vi.advanceTimersByTime(5000); });
    expect(container.querySelector('.photo-preload-pool')).toBeNull();

    // Settling latches pool warm even after leaving pane.
    rerender(photoPane(true, 1));
    act(() => { vi.advanceTimersByTime(4000); });
    const preloadImgs = Array.from(container.querySelectorAll('.photo-preload-pool img'));
    expect(preloadImgs).toHaveLength(1);
    expect(preloadImgs[0]?.getAttribute('src')).toBe(`${URL_P2}=w687-h708-p`);
    rerender(photoPane(false, 1));
    expect(container.querySelector('.photo-preload-pool')).not.toBeNull();
  });

  it('preloads backdrop for contain-fit photos and tracks ResizeObserver across loading->ready transition', () => {
    const ro = stubResizeObserver();
    setWidgetPhotos([{ id: '1', url: URL_P1, aspect_ratio: 1.5 }, { id: '2', url: URL_P2, aspect_ratio: 0.6 }], 10, { fit: 'smart' });
    const contain = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    act(() => { ro.resize(687, 708); vi.advanceTimersByTime(4000); });
    const preloadImgs = Array.from(contain.container.querySelectorAll('.photo-preload-pool img'));
    expect(preloadImgs.map((el) => el.getAttribute('src'))).toEqual([`${URL_P2}=w96-h54-c`, `${URL_P2}=w687-h708`]);
    contain.unmount();

    useDisplayStore.setState({ widgets: { [WIDGET_ID]: { meta: undefined, data: undefined, state: 'loading', timestamp: '' } } });
    const loaded = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    expect(loaded.container.querySelector('.photo-loading')).not.toBeNull();
    setWidgetPhotos([{ url: URL_P1 }], 10);
    loaded.rerender(photoPane(true));
    act(() => { ro.resize(1400, 900); });
    expect(loaded.container.querySelector('.photo-layer.photo-current')?.getAttribute('src')).toBe(`${URL_P1}=w1400-h900-p`);
  });

  it('aborts transition on Image.decode() reject or onerror and advances to next valid photo', async () => {
    const decodeCalls: string[] = [];
    class RejectingImage {
      src = '';
      decode() {
        decodeCalls.push(this.src);
        return this.src.includes('p2.jpg') ? Promise.reject(new Error('Corrupt')) : Promise.resolve();
      }
    }
    vi.stubGlobal('Image', RejectingImage);
    setWidgetPhotos([{ url: URL_P1 }, { url: URL_P2 }, { url: URL_P3 }], 10);
    const first = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    const fg1 = first.container.querySelector('.photo-layer.photo-current') as HTMLImageElement;
    await act(async () => { vi.advanceTimersByTime(10000); });
    expect(decodeCalls.some((u) => u.includes('p2.jpg'))).toBe(true);
    expect(fg1.getAttribute('src')).toBe(`${URL_P1}=w1024-h768-p`);
    expect(document.body.dataset.animating).not.toBe('1');
    await act(async () => { vi.advanceTimersByTime(10000); });
    await vi.waitFor(() => { expect(first.container.querySelector('.photo-layer.photo-next')?.getAttribute('src')).toBe(`${URL_P3}=w1024-h768-p`); });
    act(() => { vi.advanceTimersByTime(850); });
    expect(fg1.getAttribute('src')).toBe(`${URL_P3}=w1024-h768-p`);
    first.unmount();

    const instances: EventMockImage[] = [];
    class EventMockImage {
      src = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() { instances.push(this); }
    }
    vi.stubGlobal('Image', EventMockImage);
    photoDeckStateById.clear();
    setWidgetPhotos([{ url: URL_P1 }, { url: URL_P2 }, { url: URL_P3 }], 10);
    const second = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    const fg2 = second.container.querySelector('.photo-layer.photo-current') as HTMLImageElement;
    await act(async () => { vi.advanceTimersByTime(10000); });
    act(() => { instances.find((i) => i.src.includes('p2.jpg'))!.onerror?.(); });
    await vi.waitFor(() => {
      expect(document.body.dataset.animating).not.toBe('1');
      expect(fg2.getAttribute('src')).toBe(`${URL_P1}=w1024-h768-p`);
    });
    await act(async () => { vi.advanceTimersByTime(10000); });
    act(() => { instances.find((i) => i.src.includes('p3.jpg'))!.onload?.(); });
    await vi.waitFor(() => { expect(second.container.querySelector('.photo-layer.photo-next')?.getAttribute('src')).toBe(`${URL_P3}=w1024-h768-p`); });
    act(() => { vi.advanceTimersByTime(850); });
    expect(fg2.getAttribute('src')).toBe(`${URL_P3}=w1024-h768-p`);
  });

  it('preserves active photo anchor across SSE reorder update', async () => {
    const imgStub = stubDeferredImage();
    setWidgetPhotos([{ id: '1', url: URL_P1 }, { id: '2', url: URL_P2 }, { id: '3', url: URL_P3 }], 10);
    const { container, rerender } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    const currentFg = container.querySelector('.photo-layer.photo-current') as HTMLImageElement;

    act(() => { vi.advanceTimersByTime(10000); });
    await resolveAndExpectNext(container, imgStub, `${URL_P2}=w1024-h768-p`);
    expect(currentFg.getAttribute('src')).toBe(`${URL_P2}=w1024-h768-p`);

    act(() => {
      seedWidget(WIDGET_ID, widgetMeta('photo-carousel', {}), {
        photos: [{ id: '3', url: URL_P3 }, { id: '1', url: URL_P1 }, { id: '2', url: URL_P2 }],
        cycle_interval_seconds: 10,
      });
    });
    rerender(photoPane(true));
    expect(currentFg.getAttribute('src')).toBe(`${URL_P2}=w1024-h768-p`);
    expect(photoDeckStateById.get(WIDGET_ID)?.currentKey).toBe(URL_P2);
  });

  it('exhausts unseen deck without replacement before repeating', async () => {
    const imgStub = stubDeferredImage();
    setWidgetPhotos([{ id: '1', url: URL_P1 }, { id: '2', url: URL_P2 }, { id: '3', url: URL_P3 }], 10);
    const { container } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    const currentFg = container.querySelector('.photo-layer.photo-current') as HTMLImageElement;

    for (const expected of [URL_P2, URL_P3, URL_P1]) {
      imgStub.clear();
      act(() => { vi.advanceTimersByTime(10000); });
      await resolveAndExpectNext(container, imgStub, `${expected}=w1024-h768-p`);
      expect(currentFg.getAttribute('src')).toBe(`${expected}=w1024-h768-p`);
    }
  });

  it('preserves remaining cycle time across pane toggles without neighbour overwrite and skips empty URLs', async () => {
    const imgStub = stubDeferredImage();
    setWidgetPhotos([{ id: '1', url: URL_P1 }, { id: '2', url: URL_P2 }], 10);
    const first = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    act(() => { vi.advanceTimersByTime(4000); });
    first.rerender(photoPane(false, 1));
    expect(photoDeckStateById.get(WIDGET_ID)?.remainingMs).toBe(6000);
    renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel', { pane: { isCurrentPane: false, paneIndex: 2 } }).unmount();
    expect(photoDeckStateById.get(WIDGET_ID)?.remainingMs).toBe(6000);
    first.rerender(photoPane(true));
    act(() => { vi.advanceTimersByTime(5000); });
    expect(imgStub.latest).toBeNull();
    act(() => { vi.advanceTimersByTime(1000); });
    await resolveAndExpectNext(first.container, imgStub, `${URL_P2}=w1024-h768-p`);
    expect(first.container.querySelector('.photo-layer.photo-current')?.getAttribute('src')).toBe(`${URL_P2}=w1024-h768-p`);
    first.unmount();

    photoDeckStateById.clear();
    imgStub.clear();
    setWidgetPhotos([{ id: '1', url: URL_P1 }, { id: '2', url: '' }, { id: '3', url: URL_P3 }], 10);
    const skip = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    act(() => { vi.advanceTimersByTime(10000); });
    expect(photoDeckStateById.get(WIDGET_ID)?.seenKeys.has('2')).toBe(true);
    act(() => { vi.advanceTimersByTime(10000); });
    await resolveAndExpectNext(skip.container, imgStub, `${URL_P3}=w1024-h768-p`);
    expect(skip.container.querySelector('.photo-layer.photo-current')?.getAttribute('src')).toBe(`${URL_P3}=w1024-h768-p`);
  });

  it('navigates backward/forward via left-third tap, right-two-thirds tap, and nav buttons', async () => {
    const imgStub = stubDeferredImage();
    setWidgetPhotos([{ id: '1', url: URL_P1 }, { id: '2', url: URL_P2 }, { id: '3', url: URL_P3 }], 15);
    const { container } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    const root = container.querySelector('.photo-stage-hit-target') as HTMLButtonElement;
    const prevBtn = container.querySelector('.photo-nav-btn.photo-nav-prev') as HTMLButtonElement;
    const nextBtn = container.querySelector('.photo-nav-btn.photo-nav-next') as HTMLButtonElement;
    const currentFg = container.querySelector('.photo-layer.photo-current') as HTMLImageElement;
    mockHitTargetRect(root);
    expect(prevBtn.getAttribute('aria-label')).toBe('Previous photo');
    expect(nextBtn.getAttribute('aria-label')).toBe('Next photo');

    const steps: [() => void, string][] = [
      [() => { fireEvent.click(root, { clientX: 50 }); }, URL_P3],
      [() => { fireEvent.click(prevBtn); }, URL_P2],
      [() => { fireEvent.click(nextBtn); }, URL_P3],
      [() => { fireEvent.click(root, { clientX: 200 }); }, URL_P1],
      [() => { fireEvent.click(nextBtn); }, URL_P2],
    ];
    for (const [step, expected] of steps) {
      imgStub.clear();
      act(step);
      await resolveAndExpectNext(container, imgStub, `${expected}=w1024-h768-p`);
      expect(currentFg.getAttribute('src')).toBe(`${expected}=w1024-h768-p`);
    }
  });

  it('pairs portrait photos in wide containers, collapses when narrow, and keeps outgoing companions stable', async () => {
    const imgStub = stubDeferredImage();
    const ro = stubResizeObserver();
    setWidgetPhotos([
      { id: 'p1', url: 'https://example.com/portrait1.jpg', aspect_ratio: 0.75, timestamp: '2026-10-10T12:00:00Z', location: 'Chicago' },
      { id: 'l1', url: 'https://example.com/landscape1.jpg', aspect_ratio: 1.33, timestamp: '2026-10-11T12:00:00Z', location: 'Denver' },
      { id: 'p2', url: 'https://example.com/portrait2.jpg', aspect_ratio: 0.75, timestamp: '2026-10-12T12:00:00Z', location: 'Seattle' },
    ], 10);

    const first = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    act(() => { ro.resize(1400, 900); });
    const diptychImgs = first.container.querySelectorAll('.photo-layer.photo-current.photo-foreground-diptych img.photo-diptych-item');
    expect(Array.from(diptychImgs).map((el) => el.getAttribute('src'))).toEqual([
      'https://example.com/portrait1.jpg=w700-h900-p',
      'https://example.com/portrait2.jpg=w700-h900-p',
    ]);
    expect(first.container.querySelector('.photo-metadata-overlay')?.textContent).toBe('Oct 10, 2026 • Oct 12, 2026\nChicago • Seattle');

    act(() => { vi.advanceTimersByTime(10000); });
    await resolveAndExpectNext(first.container, imgStub, 'https://example.com/landscape1.jpg=w1400-h900-p');
    expect(first.container.querySelector('.photo-foreground-diptych')).toBeNull();
    expect(first.container.querySelector('.photo-metadata-overlay')?.textContent).toBe('Oct 11, 2026\nDenver');
    const deck = photoDeckStateById.get(WIDGET_ID)!;
    expect(deck.seenKeys.has('https://example.com/portrait1.jpg')).toBe(true);
    expect(deck.seenKeys.has('https://example.com/portrait2.jpg')).toBe(true);
    expect(deck.seenKeys.has('https://example.com/landscape1.jpg')).toBe(true);
    first.unmount();

    // 5+ portraits keep outgoing companion images stable until commit; narrow container drops companion.
    photoDeckStateById.clear();
    imgStub.clear();
    setWidgetPhotos([1, 2, 3, 4, 5].map((i) => ({ id: `p${i}`, url: `https://example.com/p${i}.jpg`, aspect_ratio: 0.75, timestamp: '2026-10-10T09:00:00Z', location: 'Chicago' })), 10);
    const second = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    act(() => { ro.resize(1400, 900); });
    expect(second.container.querySelector('.photo-metadata-overlay')?.textContent).toBe('Oct 10, 2026\nChicago');
    act(() => { vi.advanceTimersByTime(10000); });
    act(() => { imgStub.resolveAll(); });
    await vi.waitFor(() => {
      const next = Array.from(second.container.querySelectorAll('.photo-layer.photo-next img.photo-diptych-item'));
      expect(next.map((el) => el.getAttribute('src'))).toEqual([
        'https://example.com/p3.jpg=w700-h900-p',
        'https://example.com/p4.jpg=w700-h900-p',
      ]);
    });
    expect(Array.from(second.container.querySelectorAll('.photo-layer.photo-current img.photo-diptych-item')).map((el) => el.getAttribute('src'))).toEqual([
      'https://example.com/p1.jpg=w700-h900-p',
      'https://example.com/p2.jpg=w700-h900-p',
    ]);
    act(() => { vi.advanceTimersByTime(850); });
    expect(Array.from(second.container.querySelectorAll('.photo-layer.photo-current img.photo-diptych-item')).map((el) => el.getAttribute('src'))).toEqual([
      'https://example.com/p3.jpg=w700-h900-p',
      'https://example.com/p4.jpg=w700-h900-p',
    ]);

    act(() => { ro.resize(600, 800); });
    expect(second.container.querySelector('.photo-foreground-diptych')).toBeNull();
    expect(photoDeckStateById.get(WIDGET_ID)?.companionKey).toBeNull();
  });

  it('handles partial diptych decode failures without marking unseen companion seen', async () => {
    class PartialMockImage {
      src = '';
      decode() {
        return this.src.includes('p3_bad.jpg') || this.src.includes('p6_bad.jpg')
          ? Promise.reject(new Error('decode failed'))
          : Promise.resolve();
      }
    }
    vi.stubGlobal('Image', PartialMockImage);
    const ro = stubResizeObserver();
    setWidgetPhotos([
      { id: 'p1', url: URL_P1, aspect_ratio: 0.75 },
      { id: 'p2', url: URL_P2, aspect_ratio: 0.75 },
      { id: 'p3', url: 'https://example.com/p3_bad.jpg', aspect_ratio: 0.75 },
      { id: 'p4', url: 'https://example.com/p4.jpg', aspect_ratio: 0.75 },
      { id: 'p5', url: 'https://example.com/p5.jpg', aspect_ratio: 0.75 },
      { id: 'p6', url: 'https://example.com/p6.jpg', aspect_ratio: 0.75 },
      { id: 'p7', url: 'https://example.com/p6_bad.jpg', aspect_ratio: 0.75 },
    ], 10);

    const { container } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
    act(() => { ro.resize(1400, 900); });

    await act(async () => { vi.advanceTimersByTime(10000); });
    const deck = photoDeckStateById.get(WIDGET_ID)!;
    expect(deck.seenKeys.has('https://example.com/p3_bad.jpg')).toBe(true);
    expect(deck.seenKeys.has('https://example.com/p4.jpg')).toBe(false);

    await act(async () => { vi.advanceTimersByTime(10000); });
    await vi.waitFor(() => {
      const next = Array.from(container.querySelectorAll('.photo-layer.photo-next img.photo-diptych-item'));
      expect(next.map((el) => el.getAttribute('src'))).toEqual([
        'https://example.com/p4.jpg=w700-h900-p',
        'https://example.com/p5.jpg=w700-h900-p',
      ]);
    });
    act(() => { vi.advanceTimersByTime(850); });

    await act(async () => { vi.advanceTimersByTime(10000); });
    await vi.waitFor(() => {
      expect(container.querySelector('img.photo-layer.photo-next')?.getAttribute('src')).toBe('https://example.com/p6.jpg=w1400-h900');
    });
    expect(deck.seenKeys.has('https://example.com/p6_bad.jpg')).toBe(true);
    act(() => { vi.advanceTimersByTime(850); });
    expect(container.querySelector('.photo-foreground-diptych')).toBeNull();
    expect(deck.companionKey).toBeNull();
  });

  describe('inline video playback', () => {
    it('plays video inline, pauses rotation, restores on ended/stop, and cycles fallback suffixes on error', () => {
      setWidgetPhotos([
        { id: 'v1', url: 'https://example.com/video1', media_type: 'video' },
        { id: 'p2', url: 'https://example.com/photo2', media_type: 'photo' },
      ], 10);
      const { container } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
      expect(container.querySelector('img.photo-layer.photo-current')?.getAttribute('src')).toContain('-no');
      const hitTarget = container.querySelector('button.photo-stage-hit-target')!;
      const fgContainer = container.querySelector('.photo-foreground-container')!;
      expect(hitTarget.compareDocumentPosition(fgContainer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(fgContainer.classList.contains('pointer-events-none')).toBe(true);

      const playBtn = container.querySelector('button.photo-video-play-btn')!;
      expect(playBtn.classList.contains('pointer-events-auto')).toBe(true);
      expect(playBtn.getAttribute('aria-label')).toBe('Play video');
      fireEvent.click(playBtn);

      let videoEl = container.querySelector('video.photo-layer.photo-current.photo-video-player') as HTMLVideoElement;
      expect(videoEl.classList.contains('pointer-events-none')).toBe(true);
      expect(videoEl.getAttribute('src')).toBe('https://example.com/video1=m22');
      expect(videoEl.getAttribute('poster')).toContain('-no');
      expect(container.querySelector('button.photo-video-stop-btn')?.getAttribute('aria-label')).toBe('Stop video');
      act(() => { vi.advanceTimersByTime(15000); });
      expect(container.querySelector('video.photo-video-player')).not.toBeNull();

      fireEvent.ended(videoEl);
      expect(container.querySelector('video.photo-video-player')).toBeNull();
      expect(container.querySelector('button.photo-video-play-btn')).not.toBeNull();
      act(() => { vi.advanceTimersByTime(9000); });
      expect(container.querySelector('img.photo-layer.photo-current')?.getAttribute('src')).toContain('video1');

      // Replay and stop manually.
      fireEvent.click(container.querySelector('button.photo-video-play-btn')!);
      fireEvent.click(container.querySelector('button.photo-video-stop-btn')!);
      expect(container.querySelector('video.photo-video-player')).toBeNull();

      // Cycle m22 -> m18 -> dv -> fallback poster on repeated errors.
      fireEvent.click(container.querySelector('button.photo-video-play-btn')!);
      for (const expected of ['https://example.com/video1=m22', 'https://example.com/video1=m18', 'https://example.com/video1=dv']) {
        videoEl = container.querySelector('video.photo-video-player') as HTMLVideoElement;
        expect(videoEl.getAttribute('src')).toBe(expected);
        fireEvent.error(videoEl);
      }
      expect(container.querySelector('video.photo-video-player')).toBeNull();
      expect(container.querySelector('button.photo-video-play-btn')).not.toBeNull();
    });

    it('supports diptych video slots and clears playback on narrow resize, pane switch, or video mode', () => {
      const ro = stubResizeObserver();
      setWidgetPhotos([
        { id: 'v1', url: 'https://example.com/v1', aspect_ratio: 0.7, media_type: 'video' },
        { id: 'v2', url: 'https://example.com/v2', aspect_ratio: 0.7, media_type: 'video' },
      ], 10);
      const { container, rerender } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
      act(() => { ro.resize(1400, 900); });
      const playBtns = container.querySelectorAll('.photo-diptych-slot .photo-video-play-btn');
      expect(playBtns).toHaveLength(2);
      fireEvent.click(itemAt(playBtns, 1));
      const slot2Video = container.querySelector('.photo-diptych-slot video.photo-video-player')!;
      expect(slot2Video.getAttribute('src')).toBe('https://example.com/v2=m22');
      expect(itemAt(container.querySelectorAll('.photo-diptych-slot'), 0).querySelector('img.photo-diptych-item')).not.toBeNull();
      fireEvent.ended(slot2Video);
      expect(container.querySelector('.photo-diptych-slot video.photo-video-player')).toBeNull();

      // Secondary video cleared on narrow resize.
      fireEvent.click(itemAt(container.querySelectorAll('.photo-diptych-slot .photo-video-play-btn'), 1));
      expect(container.querySelector('.photo-diptych-slot video.photo-video-player')).not.toBeNull();
      act(() => { ro.resize(500, 800); });
      expect(container.querySelector('video.photo-video-player')).toBeNull();

      // Pane switch and fullscreen video mode both unmount inline video players.
      fireEvent.click(container.querySelector('button.photo-video-play-btn')!);
      rerender(photoPane(false));
      expect(container.querySelector('video.photo-video-player')).toBeNull();
      expect(container.querySelector('button.photo-video-play-btn')).not.toBeNull();
      rerender(photoPane(true));
      fireEvent.click(container.querySelector('button.photo-video-play-btn')!);
      act(() => { useDisplayStore.setState({ video: { mode: 'video', primary: null, pip: null } }); });
      expect(container.querySelector('video.photo-video-player')).toBeNull();
      expect(container.querySelector('button.photo-video-play-btn')).not.toBeNull();
    });

    it('never auto-plays or leaks video playback across slides when stepping to or between video slides', async () => {
      const imgStub = stubDeferredImage();
      setWidgetPhotos([
        { id: 'vA', url: 'https://example.com/videoA', media_type: 'video' },
        { id: 'pB', url: 'https://example.com/photoB', media_type: 'photo' },
        { id: 'vC', url: 'https://example.com/videoC', media_type: 'video' },
      ], 30);

      const { container } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
      const root = container.querySelector('.photo-stage-hit-target') as HTMLButtonElement;

      expect(container.querySelector('video.photo-video-player')).toBeNull();
      expect(container.querySelector('img.photo-layer.photo-current')?.getAttribute('src')).toContain('videoA=w1024-h768-p-no');
      fireEvent.click(container.querySelector('button.photo-video-play-btn')!);
      expect(container.querySelector('video.photo-video-player')?.getAttribute('src')).toBe('https://example.com/videoA=m22');

      // Step to photo slide: immediately unmounts video even before decode completes.
      act(() => { fireEvent.click(root); });
      expect(container.querySelector('video.photo-video-player')).toBeNull();
      expect(container.querySelector('button.photo-video-play-btn')).toBeNull();
      await resolveAndExpectNext(container, imgStub, 'https://example.com/photoB=w1024-h768-p');
      expect(container.querySelector('video.photo-video-player')).toBeNull();

      // Step to next video slide: stays paused until explicitly played.
      imgStub.clear();
      act(() => { fireEvent.click(root); });
      await resolveAndExpectNext(container, imgStub, 'https://example.com/videoC=w1024-h768-p-no', false);
      expect(container.querySelector('video.photo-video-player')).toBeNull();
      expect(container.querySelector('button.photo-video-play-btn')).toBeNull();
      act(() => { vi.advanceTimersByTime(850); });
      expect(container.querySelector('video.photo-video-player')).toBeNull();
      fireEvent.click(container.querySelector('button.photo-video-play-btn')!);
      expect(container.querySelector('video.photo-video-player')?.getAttribute('src')).toBe('https://example.com/videoC=m22');
    });

    it('renders -k frozen frame for GIFs by default, animates on click while pausing rotation, and restores -k on stop', () => {
      setWidgetPhotos([{ id: 'g1', url: 'https://example.com/anim1', media_type: 'gif' }, { id: 'p2', url: 'https://example.com/photo2', media_type: 'photo' }], 10);
      const { container } = renderWidget(PhotoCarouselWidget, WIDGET_ID, 'photo-carousel');
      const fgImg = container.querySelector('img.photo-layer.photo-current') as HTMLImageElement;
      expect(fgImg.getAttribute('src')).toBe('https://example.com/anim1=w1024-h768-p-k');
      expect(container.querySelector('img.photo-backdrop-current')?.getAttribute('src')).toBe('https://example.com/anim1=w96-h54-c-k');
      fireEvent.click(container.querySelector('button.photo-video-play-btn')!);
      expect(container.querySelector('video.photo-video-player')).toBeNull();
      expect(fgImg.getAttribute('src')).toBe('https://example.com/anim1=w1024-h768-p');
      act(() => { vi.advanceTimersByTime(15000); });
      expect(fgImg.getAttribute('src')).toBe('https://example.com/anim1=w1024-h768-p');
      fireEvent.click(container.querySelector('button.photo-video-stop-btn')!);
      expect(fgImg.getAttribute('src')).toBe('https://example.com/anim1=w1024-h768-p-k');
      expect(container.querySelector('button.photo-video-play-btn')).not.toBeNull();
    });
  });
});
