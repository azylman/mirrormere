import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { beginAnimation, endAnimation } from '../../perf/animating';
import { useDisplayStore } from '../../store';

export interface PhotoItem {
  id?: string; url?: string; URL?: string; width?: number; height?: number; aspect_ratio?: number;
  timestamp?: string; location?: string; album_name?: string; dominant_color?: string;
  /** 'photo', 'video' or 'gif' in practice; unknown values render as photos. */
  media_type?: string;
}
export function isVideoPhoto(photo?: PhotoItem): boolean { return photo?.media_type === 'video'; }
export function isGifPhoto(photo?: PhotoItem): boolean { return photo?.media_type === 'gif'; }
export const VIDEO_STREAM_SUFFIXES = ['=m22', '=m18', '=dv'] as const;
export function getVideoStreamURL(rawUrl?: string, suffixIndex = 0): string {
  if (!rawUrl) return '';
  const idx = Math.min(Math.max(0, suffixIndex), VIDEO_STREAM_SUFFIXES.length - 1);
  return `${rawUrl}${VIDEO_STREAM_SUFFIXES[idx]}`;
}
export interface PhotoCarouselData { photos?: PhotoItem[]; album_url?: string; cycle_interval_seconds?: number; }
export interface PhotoAlbumConfig { name?: string; source?: 'share_url' | 'ember_bridge'; url?: string; }
export type PhotoFitMode = 'smart' | 'cover' | 'contain';
export type DiptychOrientation = 'horizontal' | 'vertical' | null;
export interface PhotoCarouselConfig { albums?: PhotoAlbumConfig[]; fit?: PhotoFitMode; }
export function resolvePhotoFitMode(config?: PhotoCarouselConfig): PhotoFitMode {
  const fit = config?.fit;
  return fit === 'cover' || fit === 'contain' || fit === 'smart' ? fit : 'smart';
}
export interface ContainerSize { width: number; height: number; }
const CROSSFADE_MS = 850;
export const EMPTY_PHOTOS: PhotoItem[] = [];
export const DEFAULT_CYCLE_SECONDS = 30;
export const PHOTO_CONTROLS_HIDE_MS = 3000;
export const PHOTO_PAUSE_INACTIVITY_MS = 60000;
const OVERLAY_DATE_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
export function formatPhotoOverlayDate(timestamp?: string): string {
  if (!timestamp?.trim()) return '';
  const d = new Date(timestamp.trim()); return Number.isNaN(d.getTime()) ? '' : OVERLAY_DATE_FMT.format(d);
}
export function hasMultiplePhotoAlbums(photos: readonly PhotoItem[]): boolean {
  let firstAlbum = '';
  for (const p of photos) {
    const name = (p.album_name || '').trim(); if (!name) continue;
    if (!firstAlbum) firstAlbum = name; else if (name !== firstAlbum) return true;
  }
  return false;
}
function joinDistinctLabels(a: string, b: string): string { return a && b && a !== b ? `${a} • ${b}` : a || b; }
export function formatPhotoMetadataLabel(photo?: PhotoItem, showAlbumName = false, secondaryPhoto?: PhotoItem) {
  const date = joinDistinctLabels(formatPhotoOverlayDate(photo?.timestamp), formatPhotoOverlayDate(secondaryPhoto?.timestamp));
  const location = joinDistinctLabels((photo?.location || '').trim(), (secondaryPhoto?.location || '').trim());
  const album = showAlbumName ? joinDistinctLabels((photo?.album_name || '').trim(), (secondaryPhoto?.album_name || '').trim()) : '';
  const secondary = location && album ? `${location} • ${album}` : location || album;
  const text = date && secondary ? `${date}\n${secondary}` : date || secondary;
  return text ? { date, location, album, text } : null;
}
export function isPortraitPhoto(photo?: PhotoItem): boolean {
  if (!photo) return false;
  if (typeof photo.aspect_ratio === 'number' && photo.aspect_ratio > 0) return photo.aspect_ratio < 0.95;
  return Boolean(photo.width && photo.height && photo.width < photo.height);
}
export function isLandscapePhoto(photo?: PhotoItem): boolean {
  if (!photo) return false;
  if (typeof photo.aspect_ratio === 'number' && photo.aspect_ratio > 0) return photo.aspect_ratio > 1.05;
  return Boolean(photo.width && photo.height && photo.width > photo.height);
}
export function isWideContainer(size: ContainerSize): boolean {
  return (size.width > 0 && size.height > 0 && size.width / size.height >= 1.15) || (size.width === 0 && size.height === 0);
}
export function isTallContainer(size: ContainerSize): boolean {
  return size.width > 0 && size.height > 0 && size.width / size.height <= 0.95;
}
export function getDiptychOrientation(size: ContainerSize, fitMode: PhotoFitMode = 'smart'): DiptychOrientation {
  if (fitMode === 'contain') return null;
  if (isWideContainer(size)) return 'horizontal';
  return isTallContainer(size) ? 'vertical' : null;
}
export function getDiptychSlotSize(size: ContainerSize, orientation: DiptychOrientation): ContainerSize {
  if (orientation === 'horizontal') return { width: Math.round(size.width / 2), height: size.height };
  if (orientation === 'vertical') return { width: size.width, height: Math.round(size.height / 2) };
  return size;
}
export function isCompanionPhotoForOrientation(photo: PhotoItem | undefined, orientation: DiptychOrientation): boolean {
  return orientation === 'horizontal' ? isPortraitPhoto(photo) : orientation === 'vertical' ? isLandscapePhoto(photo) : false;
}
const SMART_CROP_MAX_RATIO = 1.25;
function getPhotoAspectRatio(photo?: PhotoItem): number | null {
  if (!photo) return null;
  if (typeof photo.aspect_ratio === 'number' && Number.isFinite(photo.aspect_ratio) && photo.aspect_ratio > 0) return photo.aspect_ratio;
  if (typeof photo.width === 'number' && typeof photo.height === 'number' && photo.width > 0 && photo.height > 0) return photo.width / photo.height;
  return null;
}
export function resolveSlideRenderFit(
  fitMode: PhotoFitMode, photo: PhotoItem | undefined, containerSize: ContainerSize, hasCompanion: boolean,
): 'cover' | 'contain' {
  if (fitMode === 'cover' || fitMode === 'contain') return fitMode;
  if (hasCompanion) return 'cover';
  const photoAR = getPhotoAspectRatio(photo);
  if (photoAR === null || containerSize.width <= 0 || containerSize.height <= 0) return 'cover';
  const containerAR = containerSize.width / containerSize.height;
  return Math.max(photoAR / containerAR, containerAR / photoAR) <= SMART_CROP_MAX_RATIO ? 'cover' : 'contain';
}
export function parsePhotoCarouselData(raw: unknown): PhotoCarouselData {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      let parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed) as unknown; } catch { /* ignore */ } }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { return {}; }
  }
  return {};
}
export function resolvePhotoCarouselSourceAndUrl(config?: PhotoCarouselConfig, data?: PhotoCarouselData): { source: 'share_url' | 'ember_bridge'; albumUrl: string } {
  if (Array.isArray(config?.albums) && config.albums.length > 0) {
    const emberEntry = config.albums.find((a) => a.source === 'ember_bridge');
    if (emberEntry) return { source: 'ember_bridge', albumUrl: (emberEntry.url || data?.album_url || '').trim() };
    return { source: 'share_url', albumUrl: (config.albums[0]?.url || data?.album_url || '').trim() };
  }
  return { source: 'share_url', albumUrl: (data?.album_url || '').trim() };
}
export function getBackdropPhotoURL(rawUrl?: string, isGif = false): string { return rawUrl ? `${rawUrl}=w96-h54-c${isGif ? '-k' : ''}` : ''; }
export function getSizedPhotoURL(rawUrl?: string, containerSize?: ContainerSize, isVideo = false, isGif = false, smartCrop = false): string {
  if (!rawUrl) return '';
  // Cap at 1x CSS pixels to avoid multi-megabyte high-DPR texture decode overhead on wall displays.
  const screenWidth = Math.round((typeof window !== 'undefined' && (window.screen.width || window.innerWidth)) || 1920);
  const screenHeight = Math.round((typeof window !== 'undefined' && (window.screen.height || window.innerHeight)) || 1080);
  const rectW = Math.round(containerSize?.width || 0);
  const rectH = Math.round(containerSize?.height || 0);
  const suffix = isVideo ? '-no' : isGif ? '-k' : '';
  return `${rawUrl}=w${rectW > 0 ? rectW : screenWidth}-h${rectH > 0 ? rectH : screenHeight}${smartCrop ? '-p' : ''}${suffix}`;
}

export interface WidgetPhotoDeckState { currentKey: string | null; companionKey: string | null; seenKeys: Set<string>; remainingMs: number | null; }
export const photoDeckStateById = new Map<string, WidgetPhotoDeckState>();

useDisplayStore.subscribe((state) => { for (const id of Array.from(photoDeckStateById.keys())) { if (!state.widgets[id]) photoDeckStateById.delete(id); } });
function getWidgetPhotoDeckState(id: string): WidgetPhotoDeckState {
  let deck = photoDeckStateById.get(id);
  if (!deck) { deck = { currentKey: null, companionKey: null, seenKeys: new Set<string>(), remainingMs: null }; photoDeckStateById.set(id, deck); }
  return deck;
}

export function getPhotoItemKey(item?: PhotoItem, fallbackIndex?: number): string {
  const rawUrl = item?.url ?? item?.URL; if (rawUrl && rawUrl.trim() !== '') return rawUrl;
  if (item?.id && item.id.trim() !== '') return item.id;
  return fallbackIndex !== undefined ? String(fallbackIndex) : '';
}
export function selectNextPhotoIndex(photos: readonly PhotoItem[], baseIndex: number, seenKeys: Set<string>): number {
  if (photos.length <= 1) return 0;
  const safeBase = ((baseIndex % photos.length) + photos.length) % photos.length;
  for (let i = 1; i < photos.length; i++) {
    const candidateIdx = (safeBase + i) % photos.length;
    if (!seenKeys.has(getPhotoItemKey(photos[candidateIdx], candidateIdx))) return candidateIdx;
  }
  seenKeys.clear(); return (safeBase + 1) % photos.length;
}
export function selectPrevPhotoIndex(photos: readonly PhotoItem[], baseIndex: number): number {
  return photos.length <= 1 ? 0 : (((baseIndex % photos.length) + photos.length) % photos.length - 1 + photos.length) % photos.length;
}

function selectCompanionIndex(
  photos: readonly PhotoItem[], primaryIndex: number, matches: (photo?: PhotoItem) => boolean, seenKeys?: ReadonlySet<string>,
): number | null {
  if (photos.length <= 1) return null;
  const safePrimary = ((primaryIndex % photos.length) + photos.length) % photos.length;
  if (!matches(photos[safePrimary])) return null;
  const primaryKey = getPhotoItemKey(photos[safePrimary], safePrimary);
  let firstFallback: number | null = null;
  for (let i = 1; i < photos.length; i++) {
    const idx = (safePrimary + i) % photos.length;
    const candidate = photos[idx];
    const rawUrl = candidate?.url ?? candidate?.URL;
    if (!rawUrl || !matches(candidate)) continue;
    const key = getPhotoItemKey(candidate, idx);
    if (key === primaryKey) continue;
    if (firstFallback === null) firstFallback = idx;
    if (!seenKeys?.has(key)) return idx;
  }
  return firstFallback;
}
export function selectCompanionPortraitIndex(photos: readonly PhotoItem[], primaryIndex: number, seenKeys?: ReadonlySet<string>): number | null { return selectCompanionIndex(photos, primaryIndex, isPortraitPhoto, seenKeys); }
export function selectCompanionLandscapeIndex(photos: readonly PhotoItem[], primaryIndex: number, seenKeys?: ReadonlySet<string>): number | null { return selectCompanionIndex(photos, primaryIndex, isLandscapePhoto, seenKeys); }
function selectCompanionForOrientation(photos: readonly PhotoItem[], primaryIndex: number, orientation: DiptychOrientation, seenKeys?: ReadonlySet<string>): number | null {
  return orientation === 'horizontal' ? selectCompanionPortraitIndex(photos, primaryIndex, seenKeys) : orientation === 'vertical' ? selectCompanionLandscapeIndex(photos, primaryIndex, seenKeys) : null;
}

export function selectPreloadPhotoIndices(photos: readonly PhotoItem[], baseIndex: number, seenKeys?: ReadonlySet<string>, count = 8): number[] {
  if (photos.length <= 1 || count <= 0) return [];
  const simSeen = new Set<string>(seenKeys);
  const safeBase = ((baseIndex % photos.length) + photos.length) % photos.length;
  simSeen.add(getPhotoItemKey(photos[safeBase], safeBase));
  const result: number[] = [];
  let cursor = safeBase;
  const maxItems = Math.min(count, photos.length - 1);
  for (let step = 0; step < photos.length && result.length < maxItems; step++) {
    const nextIdx = selectNextPhotoIndex(photos, cursor, simSeen);
    const rawUrl = photos[nextIdx]?.url ?? photos[nextIdx]?.URL;
    simSeen.add(getPhotoItemKey(photos[nextIdx], nextIdx));
    cursor = nextIdx;
    if (nextIdx !== safeBase && rawUrl && !result.includes(nextIdx)) result.push(nextIdx);
  }
  const prevIdx = selectPrevPhotoIndex(photos, safeBase);
  const prevUrl = photos[prevIdx]?.url ?? photos[prevIdx]?.URL;
  if (prevIdx !== safeBase && prevUrl && !result.includes(prevIdx)) result.push(prevIdx);
  return result;
}

function scheduleCycleTick(
  timerRef: React.RefObject<ReturnType<typeof setTimeout> | null>, activeDelayMsRef: React.RefObject<number>,
  cycleStartedAtRef: React.RefObject<number | null>, deck: WidgetPhotoDeckState, cycleIntervalSeconds: number, triggerAdvance: () => void, delayMs: number,
) {
  timerRef.current = setTimeout(() => {
    deck.remainingMs = cycleIntervalSeconds * 1000; activeDelayMsRef.current = cycleIntervalSeconds * 1000; cycleStartedAtRef.current = Date.now();
    triggerAdvance();
    scheduleCycleTick(timerRef, activeDelayMsRef, cycleStartedAtRef, deck, cycleIntervalSeconds, triggerAdvance, cycleIntervalSeconds * 1000);
  }, delayMs);
}
function preloadAndDecode(src: string): Promise<boolean> {
  const preload = new Image(); preload.src = src;
  return new Promise<boolean>((resolve) => {
    let settled = false; const finish = (ok: boolean) => { if (!settled) { settled = true; resolve(ok); } };
    if (typeof preload.decode === 'function') {
      preload.decode().then(() => { finish(true); }, () => { finish(false); }); preload.onerror = () => { finish(false); };
    } else { preload.onload = () => { finish(true); }; preload.onerror = () => { finish(false); }; }
  });
}

function resolveInitialPhotoIndex(photos: readonly PhotoItem[], deck: WidgetPhotoDeckState, orientation: DiptychOrientation = 'horizontal'): number {
  if (photos.length === 0) return 0;
  const { currentKey } = deck;
  if (currentKey) { const idx = photos.findIndex((p, i) => getPhotoItemKey(p, i) === currentKey); if (idx !== -1) { deck.seenKeys.add(currentKey); return idx; } }
  let unseenIdx = photos.findIndex((p, i) => !deck.seenKeys.has(getPhotoItemKey(p, i)));
  if (unseenIdx === -1) { deck.seenKeys.clear(); unseenIdx = 0; }
  const key = getPhotoItemKey(photos[unseenIdx], unseenIdx);
  deck.currentKey = key;
  deck.seenKeys.add(key);
  const compIdx = selectCompanionForOrientation(photos, unseenIdx, orientation, deck.seenKeys);
  const compKey = compIdx !== null ? getPhotoItemKey(photos[compIdx], compIdx) : null;
  deck.companionKey = compKey;
  if (compKey) deck.seenKeys.add(compKey);
  return unseenIdx;
}

export function useContainerSize() {
  const [containerSize, setContainerSize] = useState<ContainerSize>({ width: 0, height: 0 });
  const containerSizeRef = useRef<ContainerSize>({ width: 0, height: 0 });
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const rootRef = (node: HTMLDivElement | null) => { setElement(node); };
  useEffect(() => {
    if (!element || typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = Math.round(entry.contentRect.width), height = Math.round(entry.contentRect.height);
        if (width > 0 && height > 0 && (containerSizeRef.current.width !== width || containerSizeRef.current.height !== height)) {
          const newSize = { width, height }; containerSizeRef.current = newSize; setContainerSize(newSize);
        }
      }
    });
    ro.observe(element); return () => { ro.disconnect(); };
  }, [element]);
  return { rootRef, containerSize, containerSizeRef };
}
export type EmberSyncListener = (payload: unknown) => void;
const emberSyncListeners = new Set<EmberSyncListener>();
function handleGlobalEmberPhotosSynced(payload: unknown) {
  for (const listener of Array.from(emberSyncListeners)) { try { listener(payload); } catch { /* no-op */ } }
}
export function registerEmberSyncListener(listener: EmberSyncListener): () => void {
  emberSyncListeners.add(listener);
  if (typeof window !== 'undefined') window.onEmberPhotosSynced = handleGlobalEmberPhotosSynced;
  return () => { emberSyncListeners.delete(listener); if (emberSyncListeners.size === 0 && typeof window !== 'undefined') delete window.onEmberPhotosSynced; };
}

export interface UsePhotoSlideshowTransitionOptions {
  id: string; photos: readonly PhotoItem[]; cycleIntervalSeconds: number;
  isCurrentPane: boolean; isDocumentVisible: boolean; isVideoMode: boolean;
  isPaused: boolean; containerSizeRef: React.RefObject<ContainerSize>;
  fitMode?: PhotoFitMode; diptychOrientation?: DiptychOrientation;
}
export interface SlideTransitionState { nextIndex: number; companionIndex: number | null; active: boolean; }
function resolveSavedCompanionIndex(
  photos: readonly PhotoItem[], primaryIndex: number, companionKey: string | null | undefined, seenKeys: ReadonlySet<string>, orientation: DiptychOrientation,
): number | null {
  if (!orientation || photos.length <= 1 || !isCompanionPhotoForOrientation(photos[primaryIndex], orientation)) return null;
  if (companionKey) {
    const idx = photos.findIndex((p, i) => getPhotoItemKey(p, i) === companionKey);
    if (idx !== -1 && idx !== primaryIndex && isCompanionPhotoForOrientation(photos[idx], orientation)) return idx;
  }
  return selectCompanionForOrientation(photos, primaryIndex, orientation, seenKeys);
}
function resolveValidCompanionIdx(photos: readonly PhotoItem[], primaryIdx: number, companionIdx: number | null, orientation: DiptychOrientation): number | null {
  return orientation && companionIdx !== null && companionIdx !== primaryIdx && isCompanionPhotoForOrientation(photos[primaryIdx], orientation) && isCompanionPhotoForOrientation(photos[companionIdx], orientation) ? companionIdx : null;
}
export function usePhotoSlideshowTransition({
  id, photos, cycleIntervalSeconds, isCurrentPane, isDocumentVisible, isVideoMode, isPaused, containerSizeRef,
  fitMode = 'smart', diptychOrientation: propOrientation,
}: UsePhotoSlideshowTransitionOptions) {
  const activeOrientation: DiptychOrientation = propOrientation !== undefined ? propOrientation : (fitMode === 'contain' ? null : 'horizontal');
  const [currentIndex, setCurrentIndex] = useState(() => resolveInitialPhotoIndex(photos, getWidgetPhotoDeckState(id), activeOrientation));
  const safeIndex = photos.length > 0 ? currentIndex % photos.length : 0;
  const [rawCompanionIndex, setCurrentCompanionIndex] = useState<number | null>(() => {
    const deck = getWidgetPhotoDeckState(id);
    const compIdx = resolveSavedCompanionIndex(photos, safeIndex, deck.companionKey, deck.seenKeys, activeOrientation);
    const compKey = compIdx !== null ? getPhotoItemKey(photos[compIdx], compIdx) : null;
    deck.companionKey = compKey;
    if (compKey) deck.seenKeys.add(compKey);
    return compIdx;
  });
  const currentCompanionIndex = resolveValidCompanionIdx(photos, safeIndex, rawCompanionIndex, activeOrientation);
  const currentIndexRef = useRef(safeIndex);
  const currentCompanionIndexRef = useRef(currentCompanionIndex);
  const probeIndexRef = useRef<number | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const photosRef = useRef(photos);
  const isAnimatingRef = useRef(false);
  const [transitionState, setTransitionState] = useState<SlideTransitionState | null>(null);
  const transitionStateRef = useRef<SlideTransitionState | null>(null);
  const cycleSeqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cycleStartedAtRef = useRef<number | null>(null);
  const activeDelayMsRef = useRef<number>(cycleIntervalSeconds * 1000);
  const startAnimation = () => { if (!isAnimatingRef.current) { isAnimatingRef.current = true; beginAnimation(); } };
  const stopAnimation = () => { if (isAnimatingRef.current) { isAnimatingRef.current = false; endAnimation(); } };
  const clearPendingTransition = () => {
    cycleSeqRef.current += 1;
    stopAnimation();
    if (transitionTimeoutRef.current) { clearTimeout(transitionTimeoutRef.current); transitionTimeoutRef.current = null; }
    if (transitionStateRef.current !== null) { transitionStateRef.current = null; setTransitionState(null); }
  };

  const triggerAdvance = (direction: 'next' | 'prev' = 'next') => {
    const currentPhotos = photosRef.current;
    if (currentPhotos.length <= 1) return;
    const activeTransition = transitionStateRef.current?.active ? transitionStateRef.current : null;
    const isTransitionActive = activeTransition !== null;
    const isProbing = !isTransitionActive && probeIndexRef.current !== null;
    const baseIndex = activeTransition
      ? activeTransition.nextIndex
      : (probeIndexRef.current ?? currentIndexRef.current);

    const deck = getWidgetPhotoDeckState(id);
    const orientation = getDiptychOrientation(containerSizeRef.current, fitMode);
    const baseKey = getPhotoItemKey(currentPhotos[baseIndex], baseIndex);
    const activeCompanionIdx = activeTransition ? activeTransition.companionIndex : (isProbing ? null : currentCompanionIndexRef.current);
    const baseSecIdx = resolveValidCompanionIdx(currentPhotos, baseIndex, activeCompanionIdx, orientation);
    const baseSecKey = baseSecIdx !== null ? getPhotoItemKey(currentPhotos[baseSecIdx], baseSecIdx) : null;
    if (!isProbing) {
      deck.currentKey = baseKey;
      deck.companionKey = baseSecKey;
      if (direction === 'prev') {
        deck.seenKeys.delete(baseKey);
        if (baseSecKey) deck.seenKeys.delete(baseSecKey);
      } else {
        deck.seenKeys.add(baseKey);
        if (baseSecKey) deck.seenKeys.add(baseSecKey);
      }
    }

    if (transitionStateRef.current?.active) {
      setCurrentIndex(baseIndex); currentIndexRef.current = baseIndex;
      setCurrentCompanionIndex(baseSecIdx); currentCompanionIndexRef.current = baseSecIdx;
      stopAnimation();
      if (transitionTimeoutRef.current) { clearTimeout(transitionTimeoutRef.current); transitionTimeoutRef.current = null; }
      transitionStateRef.current = null; setTransitionState(null);
    }

    const nextIndex = direction === 'prev' ? selectPrevPhotoIndex(currentPhotos, baseIndex) : selectNextPhotoIndex(currentPhotos, baseIndex, deck.seenKeys);
    const nextPhoto = currentPhotos[nextIndex];
    const nextRawUrl = nextPhoto?.url ?? nextPhoto?.URL;
    const nextKey = getPhotoItemKey(nextPhoto, nextIndex);

    if (!nextRawUrl) {
      deck.seenKeys.add(nextKey); probeIndexRef.current = nextIndex;
      deck.remainingMs = cycleIntervalSeconds * 1000; clearPendingTransition(); setRetryTick((t) => t + 1);
      return;
    }

    const nextSecIdx = selectCompanionForOrientation(currentPhotos, nextIndex, orientation, deck.seenKeys);
    const nextSecPhoto = nextSecIdx !== null ? currentPhotos[nextSecIdx] : undefined;
    const nextSecRawUrl = nextSecPhoto?.url ?? nextSecPhoto?.URL;
    const nextSecKey = nextSecIdx !== null ? getPhotoItemKey(nextSecPhoto, nextSecIdx) : null;
    const hasNextComp = nextSecIdx !== null;
    const nextSlotSize = hasNextComp ? getDiptychSlotSize(containerSizeRef.current, orientation) : containerSizeRef.current;
    const nextSmartCrop = resolveSlideRenderFit(fitMode, nextPhoto, containerSizeRef.current, hasNextComp) === 'cover';
    const nextFgUrl = getSizedPhotoURL(nextRawUrl, nextSlotSize, isVideoPhoto(nextPhoto), isGifPhoto(nextPhoto), nextSmartCrop);
    const nextSecFgUrl = nextSecRawUrl ? getSizedPhotoURL(nextSecRawUrl, nextSlotSize, isVideoPhoto(nextSecPhoto), isGifPhoto(nextSecPhoto), true) : '';
    const seq = ++cycleSeqRef.current;
    if (transitionTimeoutRef.current) { clearTimeout(transitionTimeoutRef.current); transitionTimeoutRef.current = null; }

    const handleDecodeResult = (ok1: boolean, ok2: boolean) => {
      if (cycleSeqRef.current !== seq) return;
      if (!ok1) {
        deck.seenKeys.add(nextKey); probeIndexRef.current = nextIndex;
        deck.remainingMs = cycleIntervalSeconds * 1000; clearPendingTransition(); setRetryTick((t) => t + 1);
        return;
      }
      if (!ok2 && nextSecKey) deck.seenKeys.add(nextSecKey);
      const nextCompanionIndex = ok2 ? nextSecIdx : null;
      const finalSecKey = ok2 ? nextSecKey : null;
      probeIndexRef.current = null; startAnimation();
      const nextState: SlideTransitionState = { nextIndex, companionIndex: nextCompanionIndex, active: true };
      transitionStateRef.current = nextState; setTransitionState(nextState);

      transitionTimeoutRef.current = setTimeout(() => {
        if (cycleSeqRef.current !== seq) return;
        deck.currentKey = nextKey; deck.companionKey = finalSecKey;
        deck.seenKeys.add(nextKey);
        if (finalSecKey) deck.seenKeys.add(finalSecKey);
        setCurrentIndex(nextIndex); currentIndexRef.current = nextIndex;
        setCurrentCompanionIndex(nextCompanionIndex); currentCompanionIndexRef.current = nextCompanionIndex;
        stopAnimation(); transitionStateRef.current = null; setTransitionState(null); transitionTimeoutRef.current = null;
      }, CROSSFADE_MS);
    };

    if (nextSecFgUrl) { // preloadAndDecode resolves false instead of rejecting, so voiding is safe
      void Promise.all([preloadAndDecode(nextFgUrl), preloadAndDecode(nextSecFgUrl)]).then(([ok1, ok2]) => { handleDecodeResult(ok1, ok2); });
    } else {
      void preloadAndDecode(nextFgUrl).then((ok1) => { handleDecodeResult(ok1, true); });
    }
  };

  const stepPhoto = (direction: 'prev' | 'next') => {
    const deck = getWidgetPhotoDeckState(id);
    deck.remainingMs = cycleIntervalSeconds * 1000;
    triggerAdvance(direction);
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    if (isCurrentPane && isDocumentVisible && !isVideoMode && !isPaused) {
      activeDelayMsRef.current = cycleIntervalSeconds * 1000;
      cycleStartedAtRef.current = Date.now();
      scheduleCycleTick(timerRef, activeDelayMsRef, cycleStartedAtRef, deck, cycleIntervalSeconds, triggerAdvance, cycleIntervalSeconds * 1000);
    }
  };

  useLayoutEffect(() => {
    const orientation = getDiptychOrientation(containerSizeRef.current, fitMode);
    if (!orientation || !isCompanionPhotoForOrientation(photos[safeIndex], orientation)) {
      const deck = getWidgetPhotoDeckState(id);
      if (deck.companionKey) { deck.seenKeys.delete(deck.companionKey); deck.companionKey = null; }
      currentCompanionIndexRef.current = null;
    } else {
      currentCompanionIndexRef.current = currentCompanionIndex;
    }
    currentIndexRef.current = safeIndex; photosRef.current = photos; transitionStateRef.current = transitionState;
  });
  useEffect(() => {
    probeIndexRef.current = null;
    if (photos.length === 0) return;
    const deck = getWidgetPhotoDeckState(id);
    const targetIdx = resolveInitialPhotoIndex(photos, deck, activeOrientation);
    const compIdx = resolveSavedCompanionIndex(photos, targetIdx, deck.companionKey, deck.seenKeys, activeOrientation);
    const compKey = compIdx !== null ? getPhotoItemKey(photos[compIdx], compIdx) : null;
    if (deck.companionKey && deck.companionKey !== compKey) deck.seenKeys.delete(deck.companionKey);
    deck.companionKey = compKey;
    if (compKey) deck.seenKeys.add(compKey);
    if (currentIndexRef.current !== targetIdx) { setCurrentIndex(targetIdx); currentIndexRef.current = targetIdx; }
    if (currentCompanionIndexRef.current !== compIdx) { setCurrentCompanionIndex(compIdx); currentCompanionIndexRef.current = compIdx; }
  }, [photos, id, activeOrientation]);

  const clearPendingTransitionRef = useRef(clearPendingTransition);
  const triggerAdvanceRef = useRef(triggerAdvance);
  useEffect(() => { clearPendingTransitionRef.current = clearPendingTransition; triggerAdvanceRef.current = triggerAdvance; });

  useEffect(() => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    const shouldRun = isCurrentPane && isDocumentVisible && !isVideoMode && !isPaused && photos.length > 1;
    const deck = getWidgetPhotoDeckState(id);
    if (!shouldRun) {
      if (cycleStartedAtRef.current !== null) {
        deck.remainingMs = Math.max(1, activeDelayMsRef.current - (Date.now() - cycleStartedAtRef.current)); cycleStartedAtRef.current = null;
      }
      if (!(isPaused && isCurrentPane && isDocumentVisible && !isVideoMode && photos.length > 1)) clearPendingTransitionRef.current();
      return;
    }
    const initialDelayMs = deck.remainingMs ?? cycleIntervalSeconds * 1000;
    activeDelayMsRef.current = initialDelayMs; cycleStartedAtRef.current = Date.now();
    scheduleCycleTick(timerRef, activeDelayMsRef, cycleStartedAtRef, deck, cycleIntervalSeconds, () => { triggerAdvanceRef.current(); }, initialDelayMs);
    return () => {
      if (cycleStartedAtRef.current !== null) {
        deck.remainingMs = Math.max(1, activeDelayMsRef.current - (Date.now() - cycleStartedAtRef.current)); cycleStartedAtRef.current = null;
      }
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    };
  }, [isCurrentPane, isDocumentVisible, isVideoMode, isPaused, photos.length, cycleIntervalSeconds, retryTick, id]);

  useEffect(() => () => { clearPendingTransitionRef.current(); }, []);

  return { safeIndex, currentCompanionIndex, diptychOrientation: currentCompanionIndex !== null ? activeOrientation : null, transitionState, stepPhoto };
}
