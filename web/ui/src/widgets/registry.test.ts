import { render, waitFor } from '@testing-library/react';
import { createElement, Suspense } from 'react';
import { describe, expect, it } from 'vitest';
import { WIDGET_COMPONENTS, widgetComponentFor } from './registry';

describe('widget registry', () => {
  it('has no component for unknown or missing types, so WidgetHost falls back to LegacyWidget', () => {
    expect(widgetComponentFor(undefined)).toBeUndefined();
    expect(widgetComponentFor('not-a-widget')).toBeUndefined();
  });

  it('does not resolve inherited object keys as components', () => {
    expect(widgetComponentFor('constructor')).toBeUndefined();
    expect(widgetComponentFor('__proto__')).toBeUndefined();
  });

  it('registers spacer, tasks, weather-forecast, chat-log, calendar-feed, calendar-grid, photo-carousel, live-view, plex-recent, home-assistant, and yt-music components', () => {
    expect(widgetComponentFor('spacer')).toBeDefined();
    expect(widgetComponentFor('tasks')).toBeDefined();
    expect(widgetComponentFor('weather-forecast')).toBeDefined();
    expect(widgetComponentFor('chat-log')).toBeDefined();
    expect(widgetComponentFor('calendar-feed')).toBeDefined();
    expect(widgetComponentFor('calendar-grid')).toBeDefined();
    expect(widgetComponentFor('photo-carousel')).toBeDefined();
    expect(widgetComponentFor('live-view')).toBeDefined();
    expect(widgetComponentFor('plex-recent')).toBeDefined();
    expect(widgetComponentFor('home-assistant')).toBeDefined();
    expect(widgetComponentFor('yt-music')).toBeDefined();
  });

  it('lazily resolves a registered widget component inside Suspense', async () => {
    const LazySpacer = widgetComponentFor('spacer');
    expect(LazySpacer).toBeDefined();
    const { container } = render(
      createElement(
        Suspense,
        { fallback: createElement('div', { 'data-testid': 'loading' }) },
        LazySpacer ? createElement(LazySpacer, { id: 'reg-spacer', type: 'spacer' }) : null,
      ),
    );
    await waitFor(() => {
      expect(container.querySelector('.widget-spacer')).not.toBeNull();
    });
  });

  it('returns a registered component by type', () => {
    const Stub = () => null;
    Object.assign(WIDGET_COMPONENTS, { 'test-only-type': Stub });
    try {
      expect(widgetComponentFor('test-only-type')).toBe(Stub);
    } finally {
      delete (WIDGET_COMPONENTS as Record<string, unknown>)['test-only-type'];
    }
  });
});
