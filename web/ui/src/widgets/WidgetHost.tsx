import { Banner } from '@azylman/aerial-ui/banner';
import { Card } from '@azylman/aerial-ui/card';
import { Skeleton } from '@azylman/aerial-ui/skeleton';
import { Text } from '@azylman/aerial-ui/text';
import { createElement, memo, Suspense, useEffect, useRef, type CSSProperties } from 'react';
import { ChunkErrorBoundary } from '../shell/ChunkErrorBoundary';
import { hydratedReloadCount, needsHydrate, useDisplayStore } from '../store';
import { useWidget } from '../store/hooks';
import { LEGACY_WIDGET_FALLBACK, widgetComponentFor } from './registry';

const FLUSH_WIDGET_TYPES = new Set([
  'calendar-grid',
  'yt-music',
  'cast-control',
  'plex-recent',
  'home-assistant',
  'live-view',
  'photo-carousel',
]);

export interface WidgetHostProps {
  id: string;
  origin: [number, number];
  dimensions: [number, number];
}

/** Matches WeatherForecastWidget's extractCurrentCandidate so Card keeps standard padding while loading/errored. */
function hasWeatherCurrentConditions(data: unknown): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  const candidate = record.current ?? record.Current ?? (record.temperature !== undefined ? record : undefined);
  return Boolean(candidate && typeof candidate === 'object' && !Array.isArray(candidate));
}

/** Grid cell style from a placement, as the legacy carousel sets it (1-indexed grid lines). */
function cellStyle(origin: [number, number], dimensions: [number, number]): CSSProperties {
  const colSpan = dimensions[0] || 1;
  const rowSpan = dimensions[1] || 1;
  return {
    gridColumn: `${origin[0] + 1} / span ${colSpan}`,
    gridRow: `${origin[1] + 1} / span ${rowSpan}`,
  };
}

/**
 * One widget cell. Renders its card on the first commit, so the e-ink settle
 * predicate sees the cell before the data arrives. Fetches the widget detail on mount
 * when the store has no meta for it, or a reload of its type arrived since (a remount
 * after a reload). Re-fetches when a widget.reload names its
 * type; a reload that arrives while the carousel is paused waits for resume.
 */
export const WidgetHost = memo(function WidgetHost({ id, origin, dimensions }: WidgetHostProps) {
  const entry = useWidget(id);
  const type = entry.meta?.type;
  const reloads = useDisplayStore((s) => (type === undefined ? undefined : s.widgetReloads[type]));
  const paused = useDisplayStore((s) => s.carousel.paused);
  // The type and reload count this cell last acted on. Meta arrives after mount, so the
  // first time a type appears it becomes the baseline and does not count as a reload.
  const seen = useRef({ type, count: type === undefined ? 0 : hydratedReloadCount(id) });

  const dimCols = dimensions[0];
  const dimRows = dimensions[1];

  useEffect(() => {
    const currentDims: [number, number] = [dimCols, dimRows];
    if (needsHydrate(id, currentDims)) {
      // This fetch reads the latest reload count, so the reload effect must not repeat it.
      const reloadsNow = useDisplayStore.getState().widgetReloads;
      seen.current = { ...seen.current, count: reloadsNow[seen.current.type ?? ''] ?? 0 };
      const currentEntry = useDisplayStore.getState().widgets[id];
      const metaDims = currentEntry?.meta?.dimensions;
      const dimChanged =
        metaDims !== undefined &&
        (metaDims[0] !== dimCols || metaDims[1] !== dimRows);
      useDisplayStore
        .getState()
        .hydrateWidget(id, dimChanged ? { fresh: true } : undefined)
        .catch((err: unknown) => {
          console.warn(`[mirrormere] widget ${id} hydrate failed:`, err);
        });
    }
  }, [id, dimCols, dimRows]);

  useEffect(() => {
    const count = reloads ?? 0;
    if (seen.current.type !== type) {
      // The first time this cell learns its type, the reloads already counted are its baseline.
      seen.current = { type, count: hydratedReloadCount(id) };
    }
    if (paused || count <= seen.current.count) return;
    seen.current = { type, count };
    useDisplayStore.getState().hydrateWidget(id).catch((err: unknown) => {
      console.warn(`[mirrormere] widget ${id} reload hydrate failed:`, err);
    });
  }, [id, type, reloads, paused]);

  // No meta yet means no type to pick a component for; the cell stays empty until the detail arrives.
  const componentFn = type === undefined ? undefined : (widgetComponentFor(type) ?? LEGACY_WIDGET_FALLBACK);
  const placeholder = (
    <div
      role="status"
      aria-label={type ? `Loading ${type} widget` : 'Loading widget'}
      className="widget-card-placeholder flex h-full w-full min-w-0 flex-col justify-center gap-2 p-4"
    >
      <Skeleton variant="line" count={2} />
      <Text as="span" size="xs" tone="muted" truncate>
        {type ?? ''}
      </Text>
    </div>
  );
  const errorFallback = (
    <div className="widget-card-placeholder flex h-full w-full min-w-0 items-center p-4">
      <Banner tone="danger" role="alert" className="w-full min-w-0">
        <Text as="span" size="xs" tone="danger" truncate>
          {type ?? ''}
        </Text>
      </Banner>
    </div>
  );
  const content = componentFn ? (
    <ChunkErrorBoundary label={`widget:${type ?? id}`} fallback={errorFallback} resetKey={type}>
      <Suspense fallback={placeholder}>{createElement(componentFn, { id, type: type ?? '' })}</Suspense>
    </ChunkErrorBoundary>
  ) : (
    placeholder
  );
  const isBare = type === 'spacer' || componentFn === LEGACY_WIDGET_FALLBACK;
  if (isBare) {
    return (
      <div
        className={`widget-card flex min-w-0 min-h-0 flex-col overflow-hidden${type === 'spacer' ? ' pointer-events-none' : ''}`}
        aria-hidden={type === 'spacer' ? true : undefined}
        data-widget-id={id}
        data-widget-type={type}
        style={cellStyle(origin, dimensions)}
      >
        {content}
      </div>
    );
  }
  const isSchoolDayWeather =
    type === 'weather-forecast' &&
    entry.meta?.config.mode === 'school-day' &&
    hasWeatherCurrentConditions(entry.data);
  const padding = (type !== undefined && FLUSH_WIDGET_TYPES.has(type)) || isSchoolDayWeather ? 'none' : 'default';
  return (
    // @azylman/aerial-ui Card base classes already apply flex, flex-col, and overflow-hidden.
    <Card
      padding={padding}
      className="widget-card min-h-0"
      data-widget-id={id}
      data-widget-type={type}
      style={cellStyle(origin, dimensions)}
    >
      {content}
    </Card>
  );
});
