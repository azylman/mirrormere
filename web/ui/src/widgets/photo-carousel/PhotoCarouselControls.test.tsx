import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, act } from '@testing-library/react';
import {
  PhotoCarouselWidget,
  PHOTO_CONTROLS_HIDE_MS,
  PHOTO_PAUSE_INACTIVITY_MS,
  photoDeckStateById,
  formatPhotoOverlayDate,
  formatPhotoMetadataLabel,
  hasMultiplePhotoAlbums,
  isLandscapePhoto,
  isTallContainer,
  selectCompanionLandscapeIndex,
  resolvePhotoFitMode,
  resolveSlideRenderFit,
} from './PhotoCarouselWidget';
import { useDisplayStore } from '../../store';
import { PaneContext } from '../../carousel/PaneContext';
import type { PhotoItem } from './photoCarouselHelpers';
import { renderWidget, seedWidget, widgetMeta } from '../../test-utils/widget';
import { itemAt } from '../../test-utils/lookup';
import { stubResizeObserver } from '../../test-utils/resizeObserver';

/** Seeds the w-photo-1 carousel with `photos` and an optional cycle interval. */
function setWidgetPhotos(photos: PhotoItem[], cycleSeconds?: number, config: Record<string, unknown> = {}) {
  seedWidget('w-photo-1', widgetMeta('photo-carousel', config), { photos, ...(cycleSeconds !== undefined ? { cycle_interval_seconds: cycleSeconds } : {}) });
}

describe('PhotoCarouselWidget transport controls', () => {
  const widgetId = 'w-photo-1';

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
  });

  it('pauses automatic cycling when photo-pause-pill is clicked and auto-resumes after PHOTO_PAUSE_INACTIVITY_MS', async () => {
    let resolveDecode: (() => void) | null = null;
    const originalImage = window.Image;
    class MockImage {
      src = '';
      decode() {
        return new Promise<void>((res) => { resolveDecode = res; });
      }
    }
    // @ts-expect-error mock window.Image
    window.Image = MockImage;

    try {
      setWidgetPhotos([
        { id: '1', url: 'https://example.com/p1.jpg' },
        { id: '2', url: 'https://example.com/p2.jpg' },
      ], 10);

      const { container } = renderWidget(PhotoCarouselWidget, widgetId, 'photo-carousel');

      const pausePill = container.querySelector('.photo-pause-pill') as HTMLButtonElement;
      expect(pausePill.getAttribute('data-paused')).toBe('false');
      expect(pausePill.getAttribute('aria-pressed')).toBe('false');
      expect(pausePill.getAttribute('aria-label')).toBe('Pause slideshow');

      act(() => { vi.advanceTimersByTime(4000); });
      expect(resolveDecode).toBeNull();

      act(() => { fireEvent.click(pausePill); });
      expect(pausePill.getAttribute('data-paused')).toBe('true');
      expect(pausePill.getAttribute('aria-pressed')).toBe('true');
      expect(pausePill.getAttribute('aria-label')).toBe('Resume slideshow');

      act(() => { vi.advanceTimersByTime(20000); });
      expect(resolveDecode).toBeNull();

      // Advance remaining time up to PHOTO_PAUSE_INACTIVITY_MS (60s total)
      act(() => { vi.advanceTimersByTime(PHOTO_PAUSE_INACTIVITY_MS - 20000); });
      expect(pausePill.getAttribute('data-paused')).toBe('false');
      expect(pausePill.getAttribute('aria-pressed')).toBe('false');
      expect(pausePill.getAttribute('aria-label')).toBe('Pause slideshow');

      // Remaining cycle time (6s) resumes
      act(() => { vi.advanceTimersByTime(5000); });
      expect(resolveDecode).toBeNull();

      act(() => { vi.advanceTimersByTime(1000); });
      expect(resolveDecode).not.toBeNull();
      act(() => {
        resolveDecode!();
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.photo-layer.photo-next')?.getAttribute('src')).toBe('https://example.com/p2.jpg=w1024-h768-p');
      });
    } finally {
      window.Image = originalImage;
    }
  });

  it('makes transport controls visible on tap and auto-hides after PHOTO_CONTROLS_HIDE_MS when not paused', async () => {
    setWidgetPhotos([
      { id: '1', url: 'https://example.com/p1.jpg' },
      { id: '2', url: 'https://example.com/p2.jpg' },
    ], 60);

    const { container } = renderWidget(PhotoCarouselWidget, widgetId, 'photo-carousel');

    const controls = container.querySelector('.photo-transport-controls') as HTMLDivElement;
    expect(controls.classList.contains('visible')).toBe(false);

    const root = container.querySelector('.photo-stage-hit-target') as HTMLButtonElement;
    act(() => { fireEvent.click(root); });
    expect(controls.classList.contains('visible')).toBe(true);

    act(() => { vi.advanceTimersByTime(2000); });
    expect(controls.classList.contains('visible')).toBe(true);

    act(() => { vi.advanceTimersByTime(PHOTO_CONTROLS_HIDE_MS - 2000); });
    expect(controls.classList.contains('visible')).toBe(false);

    const pausePill = container.querySelector('.photo-pause-pill') as HTMLButtonElement;
    act(() => { fireEvent.click(pausePill); });
    expect(controls.classList.contains('visible')).toBe(true);

    act(() => { vi.advanceTimersByTime(10000); });
    expect(controls.classList.contains('visible')).toBe(true);

    act(() => { fireEvent.click(pausePill); });
    expect(controls.classList.contains('visible')).toBe(true);

    act(() => { vi.advanceTimersByTime(PHOTO_CONTROLS_HIDE_MS); });
    expect(controls.classList.contains('visible')).toBe(false);
  });

  it('cleans up pause inactivity timer on unmount while paused', () => {
    setWidgetPhotos([
      { id: '1', url: 'https://example.com/p1.jpg' },
      { id: '2', url: 'https://example.com/p2.jpg' },
    ], 10);

    const baselineTimers = vi.getTimerCount();
    const { container, unmount } = renderWidget(PhotoCarouselWidget, widgetId, 'photo-carousel');

    const pausePill = container.querySelector('.photo-pause-pill') as HTMLButtonElement;
    act(() => { fireEvent.click(pausePill); });
    expect(pausePill.getAttribute('data-paused')).toBe('true');
    expect(vi.getTimerCount()).toBeGreaterThan(baselineTimers);

    unmount();
    expect(vi.getTimerCount()).toBe(baselineTimers);
  });

  it('saves deck.remainingMs when entering video mode while cycling', () => {
    setWidgetPhotos([
      { id: '1', url: 'https://example.com/p1.jpg' },
      { id: '2', url: 'https://example.com/p2.jpg' },
    ], 20);

    renderWidget(PhotoCarouselWidget, widgetId, 'photo-carousel');

    act(() => { vi.advanceTimersByTime(5000); });

    act(() => {
      useDisplayStore.setState({
        video: {
          mode: 'video',
          primary: { id: 'v1', stream_url: 'http://stream', type: 'mjpeg' },
          pip: null,
        },
      });
    });

    const deck = photoDeckStateById.get(widgetId);
    expect(deck?.remainingMs).toBeDefined();
    expect(deck?.remainingMs).toBeLessThanOrEqual(15000);
  });

  it('handles transport control button clicks: play/pause, prev, next, single photo guard, and PascalCase URL', () => {
    // 1. Single photo guard: tapping root returns early at photos.length <= 1
    setWidgetPhotos([
      { id: '1', url: 'https://example.com/p1.jpg' },
    ], 10);

    const { container: singleContainer } = renderWidget(PhotoCarouselWidget, 'single-photo-widget', 'photo-carousel');

    const rootSingle = singleContainer.querySelector('.widget-photo-carousel') as HTMLDivElement;
    expect(singleContainer.querySelector('.photo-transport-controls')).toBeNull();
    act(() => { fireEvent.click(rootSingle); });

    // 2. Multiple photos with PascalCase URL and transport controls
    setWidgetPhotos([
      { id: '1', url: 'https://example.com/p1.jpg' },
      { id: '2', URL: 'https://example.com/p2.jpg' },
      { id: '3', url: 'https://example.com/p3.jpg' },
    ], 20);

    const { container } = renderWidget(PhotoCarouselWidget, widgetId, 'photo-carousel');

    const root = container.querySelector('.photo-stage-hit-target') as HTMLButtonElement;
    act(() => { fireEvent.click(root); });

    const playPauseBtn = container.querySelector('.photo-pause-pill') as HTMLButtonElement;
    const prevBtn = container.querySelector('.photo-nav-prev') as HTMLButtonElement;
    const nextBtn = container.querySelector('.photo-nav-next') as HTMLButtonElement;
    expect(playPauseBtn.classList.contains('photo-nav-btn')).toBe(true);
    expect(playPauseBtn.querySelector('[data-slot="mask-icon"]')).not.toBeNull();
    expect(playPauseBtn.textContent).toBe('');
    expect(prevBtn.querySelector('[data-slot="mask-icon"]')).not.toBeNull();
    expect(nextBtn.querySelector('[data-slot="mask-icon"]')).not.toBeNull();

    act(() => { fireEvent.click(playPauseBtn); });
    expect(playPauseBtn.getAttribute('aria-label')).toBe('Resume slideshow');
    expect(playPauseBtn.querySelector('[data-slot="mask-icon"]')).not.toBeNull();
    expect(playPauseBtn.textContent).toBe('');

    act(() => { fireEvent.click(nextBtn); });
    act(() => { fireEvent.click(prevBtn); });

    act(() => {
      useDisplayStore.setState({
        // @ts-expect-error test mode omission
        video: {
          primary: { id: 'v1', stream_url: 'http://stream', type: 'mjpeg' },
          pip: null,
        },
      });
    });

    act(() => {
      useDisplayStore.setState({
        video: { mode: 'widgets', primary: null, pip: null },
      });
    });
  });

  it('formats metadata labels, resolves adaptive overlay theme, and renders Nest Hub photo overlay across single and multi-album configs', () => {
    expect(formatPhotoOverlayDate('')).toBe('');
    expect(formatPhotoOverlayDate('   ')).toBe('');
    expect(formatPhotoOverlayDate('not-a-date')).toBe('');
    expect(formatPhotoOverlayDate('2026-10-30T14:30:00Z')).toBe('Oct 30, 2026');

    expect(formatPhotoMetadataLabel(undefined)).toBeNull();
    expect(formatPhotoMetadataLabel({ id: '1', url: 'https://example.com/1.jpg' })).toBeNull();
    expect(formatPhotoMetadataLabel({ location: '  Emeryville  ', timestamp: '2026-10-30T14:30:00Z', album_name: 'AZAZAZAZ' }, false)).toEqual({
      date: 'Oct 30, 2026',
      location: 'Emeryville',
      album: '',
      text: 'Oct 30, 2026\nEmeryville',
    });
    expect(formatPhotoMetadataLabel({ location: 'Emeryville', timestamp: '2026-10-30T14:30:00Z', album_name: 'AZAZAZAZ' }, true)).toEqual({
      date: 'Oct 30, 2026',
      location: 'Emeryville',
      album: 'AZAZAZAZ',
      text: 'Oct 30, 2026\nEmeryville • AZAZAZAZ',
    });
    expect(formatPhotoMetadataLabel({ location: 'Tokyo, Japan' })).toEqual({
      date: '',
      location: 'Tokyo, Japan',
      album: '',
      text: 'Tokyo, Japan',
    });
    expect(formatPhotoMetadataLabel({ album_name: 'Family Album' }, true)).toEqual({
      date: '',
      location: '',
      album: 'Family Album',
      text: 'Family Album',
    });

    expect(hasMultiplePhotoAlbums([])).toBe(false);
    expect(hasMultiplePhotoAlbums([{ album_name: 'Family' }, { album_name: 'Family' }])).toBe(false);
    expect(hasMultiplePhotoAlbums([{ album_name: 'Family' }, { album_name: 'Vacation' }])).toBe(true);

    // 1. Single album configured -> omits album name ("Oct 30, 2026\nEmeryville")
    photoDeckStateById.clear();
    setWidgetPhotos([
      {
        id: '1',
        url: 'https://example.com/dark.jpg',
        timestamp: '2026-10-30T14:30:00Z',
        location: 'Emeryville',
        album_name: 'Family Album',
        dominant_color: '#221c28',
      },
    ], 10);

    const { container } = renderWidget(PhotoCarouselWidget, widgetId, 'photo-carousel');

    const overlay1 = container.querySelector('.photo-metadata-overlay') as HTMLDivElement;
    expect(overlay1).not.toBeNull();
    expect(overlay1.getAttribute('aria-label')).toBe('Oct 30, 2026\nEmeryville');
    expect(overlay1.textContent).toBe('Oct 30, 2026\nEmeryville');

    // 2. Multiple albums configured in config.albums -> includes album name ("Oct 30, 2026\nEmeryville • AZAZAZAZ")
    act(() => {
      photoDeckStateById.clear();
      setWidgetPhotos(
        [
          {
            id: '2',
            url: 'https://example.com/light.jpg',
            timestamp: '2026-10-30T14:30:00Z',
            location: 'Emeryville',
            album_name: 'AZAZAZAZ',
            dominant_color: '#f2f0eb',
          },
        ],
        10,
        {
          albums: [
            { name: 'AZAZAZAZ', source: 'share_url', url: 'https://photos.app.goo.gl/a1' },
            { name: 'Trip 2026', source: 'share_url', url: 'https://photos.app.goo.gl/a2' },
          ],
        },
      );
    });

    const overlay2 = container.querySelector('.photo-metadata-overlay') as HTMLDivElement;
    expect(overlay2).not.toBeNull();
    expect(overlay2.getAttribute('aria-label')).toBe('Oct 30, 2026\nEmeryville • AZAZAZAZ');
    expect(overlay2.textContent).toBe('Oct 30, 2026\nEmeryville • AZAZAZAZ');

    // 3. Render photo with location only
    act(() => {
      photoDeckStateById.clear();
      setWidgetPhotos([
        { id: 'loc-only', url: 'https://example.com/loc.jpg', location: 'Kyoto, Japan' },
      ], 10);
    });
    expect(container.querySelector('.photo-metadata-overlay')?.getAttribute('aria-label')).toBe('Kyoto, Japan');

    // 4. Render photo with no location or timestamp -> no overlay
    act(() => {
      photoDeckStateById.clear();
      setWidgetPhotos([
        { id: '3', url: 'https://example.com/plain.jpg' },
      ], 10);
    });
    expect(container.querySelector('.photo-metadata-overlay')).toBeNull();
  });
});

describe('PhotoCarouselWidget adaptive smart photo layout', () => {
  const widgetId = 'w-photo-1';
  beforeEach(() => { vi.useFakeTimers(); photoDeckStateById.clear(); });
  afterEach(() => { vi.clearAllTimers(); photoDeckStateById.clear(); });

  it('resolves fit mode, landscape orientation, tall containers, landscape companions, and render fit thresholds', () => {
    expect(resolvePhotoFitMode()).toBe('smart');
    expect(resolvePhotoFitMode({})).toBe('smart');
    expect(resolvePhotoFitMode({ fit: 'smart' })).toBe('smart');
    expect(resolvePhotoFitMode({ fit: 'cover' })).toBe('cover');
    expect(resolvePhotoFitMode({ fit: 'contain' })).toBe('contain');
    // @ts-expect-error verifying runtime fallback for unknown config value
    expect(resolvePhotoFitMode({ fit: 'fill' })).toBe('smart');

    expect(isLandscapePhoto(undefined)).toBe(false);
    expect(isLandscapePhoto({ url: 'https://example.com/x.jpg' })).toBe(false);
    expect(isLandscapePhoto({ aspect_ratio: 1.05 })).toBe(false);
    expect(isLandscapePhoto({ aspect_ratio: 1.06 })).toBe(true);
    expect(isLandscapePhoto({ width: 1200, height: 800 })).toBe(true);
    expect(isLandscapePhoto({ width: 800, height: 1200 })).toBe(false);

    expect(isTallContainer({ width: 0, height: 0 })).toBe(false);
    expect(isTallContainer({ width: 950, height: 1000 })).toBe(true);
    expect(isTallContainer({ width: 600, height: 1000 })).toBe(true);
    expect(isTallContainer({ width: 960, height: 1000 })).toBe(false);
    expect(isTallContainer({ width: 1000, height: 1000 })).toBe(false);
    expect(isTallContainer({ width: 1400, height: 900 })).toBe(false);

    const deck = [
      { id: 'l1', url: 'https://example.com/l1.jpg', aspect_ratio: 1.5 },
      { id: 'p1', url: 'https://example.com/p1.jpg', aspect_ratio: 0.75 },
      { id: 'l2', url: '', aspect_ratio: 1.5 },
      { id: 'l3', url: 'https://example.com/l3.jpg', aspect_ratio: 1.33 },
      { id: 'l4', url: 'https://example.com/l4.jpg', width: 1600, height: 900 },
    ];
    expect(selectCompanionLandscapeIndex(deck, 1, new Set())).toBeNull();
    expect(selectCompanionLandscapeIndex(deck, 0, new Set())).toBe(3);
    expect(selectCompanionLandscapeIndex(deck, 0, new Set(['https://example.com/l3.jpg']))).toBe(4);
    expect(selectCompanionLandscapeIndex(deck, 0, new Set(['https://example.com/l3.jpg', 'https://example.com/l4.jpg']))).toBe(3);

    expect(resolveSlideRenderFit('cover', { aspect_ratio: 0.5 }, { width: 1600, height: 900 }, false)).toBe('cover');
    expect(resolveSlideRenderFit('contain', { aspect_ratio: 1.77 }, { width: 1600, height: 900 }, true)).toBe('contain');
    expect(resolveSlideRenderFit('smart', { aspect_ratio: 0.5 }, { width: 1600, height: 900 }, true)).toBe('cover');
    expect(resolveSlideRenderFit('smart', undefined, { width: 1600, height: 900 }, false)).toBe('cover');
    expect(resolveSlideRenderFit('smart', { url: 'https://example.com/x.jpg' }, { width: 1600, height: 900 }, false)).toBe('cover');
    expect(resolveSlideRenderFit('smart', { aspect_ratio: 0.5 }, { width: 0, height: 0 }, false)).toBe('cover');
    expect(resolveSlideRenderFit('smart', { aspect_ratio: 1.25 }, { width: 1000, height: 1000 }, false)).toBe('cover');
    expect(resolveSlideRenderFit('smart', { aspect_ratio: 0.8 }, { width: 1000, height: 1000 }, false)).toBe('cover');
    expect(resolveSlideRenderFit('smart', { aspect_ratio: 1.26 }, { width: 1000, height: 1000 }, false)).toBe('contain');
    expect(resolveSlideRenderFit('smart', { width: 750, height: 1000 }, { width: 1000, height: 1000 }, false)).toBe('contain');
  });

  it('applies smart cover/contain threshold and explicit cover/contain overrides in DOM', () => {
    const ro = stubResizeObserver();
    const wrap = () => <PaneContext.Provider value={{ isCurrentPane: true, paneIndex: 0 }}><PhotoCarouselWidget id={widgetId} type="photo-carousel" /></PaneContext.Provider>;
    setWidgetPhotos([{ id: '1', url: 'https://example.com/mild.jpg', aspect_ratio: 1.5 }], 10);
    const { container, rerender } = renderWidget(PhotoCarouselWidget, widgetId, 'photo-carousel');
    act(() => { ro.resize(1400, 1000); });
    const root = container.querySelector('.widget-photo-carousel') as HTMLDivElement;
    const curImg = () => container.querySelector('.photo-layer.photo-current') as HTMLImageElement;
    expect(root.getAttribute('data-fit')).toBe('cover');
    expect(root.getAttribute('data-has-backdrop')).toBe('false');
    expect(curImg().getAttribute('data-slide-fit')).toBe('cover');
    expect(curImg().getAttribute('src')).toBe('https://example.com/mild.jpg=w1400-h1000-p');

    act(() => {
      photoDeckStateById.clear();
      setWidgetPhotos([{ id: '2', url: 'https://example.com/tall.jpg', aspect_ratio: 0.67 }], 10);
    });
    rerender(wrap());
    expect(root.getAttribute('data-fit')).toBe('contain');
    expect(root.getAttribute('data-has-backdrop')).toBe('true');
    expect(curImg().getAttribute('data-slide-fit')).toBe('contain');
    expect(curImg().getAttribute('src')).toBe('https://example.com/tall.jpg=w1400-h1000');

    act(() => {
      photoDeckStateById.clear();
      setWidgetPhotos([{ id: '2', url: 'https://example.com/tall.jpg', aspect_ratio: 0.67 }], 10, { fit: 'cover' });
    });
    rerender(wrap());
    expect(root.getAttribute('data-fit')).toBe('cover');
    expect(root.getAttribute('data-has-backdrop')).toBe('false');
    expect(curImg().getAttribute('data-slide-fit')).toBe('cover');
    expect(curImg().getAttribute('src')).toBe('https://example.com/tall.jpg=w1400-h1000-p');

    act(() => {
      photoDeckStateById.clear();
      setWidgetPhotos([
        { id: 'p1', url: 'https://example.com/p1.jpg', aspect_ratio: 0.75 },
        { id: 'p2', url: 'https://example.com/p2.jpg', aspect_ratio: 0.75 },
      ], 10, { fit: 'contain' });
    });
    rerender(wrap());
    expect(root.getAttribute('data-fit')).toBe('contain');
    expect(root.getAttribute('data-has-backdrop')).toBe('true');
    expect(container.querySelector('.photo-foreground-diptych')).toBeNull();
    expect(curImg().getAttribute('data-slide-fit')).toBe('contain');
    expect(curImg().getAttribute('src')).toBe('https://example.com/p1.jpg=w1400-h1000');
  });

  it('pairs two landscape photos vertically in tall containers with half-height smart-crop URLs and clears companion on resize', () => {
    const ro = stubResizeObserver();
    setWidgetPhotos([
      { id: 'l1', url: 'https://example.com/l1.jpg', aspect_ratio: 1.5, timestamp: '2026-10-10T12:00:00Z', location: 'Oslo' },
      { id: 'p1', url: 'https://example.com/p1.jpg', aspect_ratio: 0.75, timestamp: '2026-10-11T12:00:00Z', location: 'Paris' },
      { id: 'l2', url: 'https://example.com/l2.jpg', aspect_ratio: 1.6, timestamp: '2026-10-12T12:00:00Z', location: 'Rome' },
    ], 10);
    const { container } = renderWidget(PhotoCarouselWidget, widgetId, 'photo-carousel');
    act(() => { ro.resize(600, 1000); });
    const root = container.querySelector('.widget-photo-carousel') as HTMLDivElement;
    expect(root.getAttribute('data-fit')).toBe('cover');
    expect(root.getAttribute('data-has-backdrop')).toBe('false');
    const diptych = container.querySelector('.photo-layer.photo-current.photo-foreground-diptych.photo-foreground-diptych--vertical');
    expect(diptych).not.toBeNull();
    expect(diptych?.getAttribute('data-slide-fit')).toBe('cover');
    const imgs = diptych!.querySelectorAll('img.photo-diptych-item');
    expect(imgs.length).toBe(2);
    expect(itemAt(imgs, 0).getAttribute('src')).toBe('https://example.com/l1.jpg=w600-h500-p');
    expect(itemAt(imgs, 1).getAttribute('src')).toBe('https://example.com/l2.jpg=w600-h500-p');
    expect(container.querySelector('.photo-metadata-overlay')?.textContent).toBe('Oct 10, 2026 • Oct 12, 2026\nOslo • Rome');

    act(() => { ro.resize(1400, 900); });
    expect(container.querySelector('.photo-foreground-diptych')).toBeNull();
    expect(container.querySelector('.photo-layer.photo-current')?.getAttribute('src')).toBe('https://example.com/l1.jpg=w1400-h900-p');
    const deck = photoDeckStateById.get(widgetId);
    expect(deck?.companionKey).toBeNull();
    expect(deck?.seenKeys.has('https://example.com/l2.jpg')).toBe(false);
  });

  it('preserves per-layer data-slide-fit and keeps backdrop visible across cover <-> contain crossfades', async () => {
    const decodeResolvers: (() => void)[] = [];
    const originalImage = window.Image;
    class MockImage {
      src = '';
      decode() { return new Promise<void>((res) => { decodeResolvers.push(res); }); }
    }
    // @ts-expect-error mock window.Image
    window.Image = MockImage;
    const ro = stubResizeObserver();
    try {
      setWidgetPhotos([
        { id: 'c1', url: 'https://example.com/land.jpg', aspect_ratio: 1.78 },
        { id: 'c2', url: 'https://example.com/port.jpg', aspect_ratio: 0.67 },
      ], 10);
      const { container } = renderWidget(PhotoCarouselWidget, widgetId, 'photo-carousel');
      act(() => { ro.resize(1600, 900); });
      const root = container.querySelector('.widget-photo-carousel') as HTMLDivElement;
      expect(root.getAttribute('data-fit')).toBe('cover');
      expect(root.getAttribute('data-has-backdrop')).toBe('false');

      act(() => { vi.advanceTimersByTime(10000); });
      act(() => { while (decodeResolvers.length > 0) decodeResolvers.shift()?.(); });
      await vi.waitFor(() => {
        expect(container.querySelector('.photo-layer.photo-next')?.getAttribute('src')).toBe('https://example.com/port.jpg=w1600-h900');
      });
      expect(root.getAttribute('data-fit')).toBe('contain');
      expect(root.getAttribute('data-has-backdrop')).toBe('true');
      expect(container.querySelector('.photo-layer.photo-current')?.getAttribute('data-slide-fit')).toBe('cover');
      expect(container.querySelector('.photo-layer.photo-next')?.getAttribute('data-slide-fit')).toBe('contain');
      act(() => { vi.advanceTimersByTime(850); });
      expect(container.querySelector('.photo-layer.photo-current')?.getAttribute('data-slide-fit')).toBe('contain');
      expect(root.getAttribute('data-has-backdrop')).toBe('true');

      act(() => { vi.advanceTimersByTime(10000); });
      act(() => { while (decodeResolvers.length > 0) decodeResolvers.shift()?.(); });
      await vi.waitFor(() => {
        expect(container.querySelector('.photo-layer.photo-next')?.getAttribute('src')).toBe('https://example.com/land.jpg=w1600-h900-p');
      });
      expect(root.getAttribute('data-fit')).toBe('cover');
      expect(root.getAttribute('data-has-backdrop')).toBe('true');
      expect(container.querySelector('.photo-layer.photo-current')?.getAttribute('data-slide-fit')).toBe('contain');
      expect(container.querySelector('.photo-layer.photo-next')?.getAttribute('data-slide-fit')).toBe('cover');
      act(() => { vi.advanceTimersByTime(850); });
      expect(container.querySelector('.photo-layer.photo-current')?.getAttribute('data-slide-fit')).toBe('cover');
      expect(root.getAttribute('data-has-backdrop')).toBe('false');
    } finally {
      window.Image = originalImage;
    }
  });
});
