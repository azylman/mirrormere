import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { seedWidget, widgetMeta } from '../../test-utils/widget';
import { WidgetHost } from '../WidgetHost';
import { WebEmbedWidget } from './WebEmbedWidget';

describe('WebEmbedWidget', () => {
  it('renders iframe, custom title header, and swipe edge rails from config', () => {
    seedWidget(
      'embed-custom',
      widgetMeta('web-embed', { url: 'https://ha.example.local/lovelace', title: 'Kitchen Panel' }, [3, 2]),
      {},
      'healthy',
    );

    const { container } = render(<WebEmbedWidget id="embed-custom" type="web-embed" />);
    expect(container.querySelector('.widget-web-embed')?.getAttribute('data-widget-type')).toBe('web-embed');
    expect(container.querySelector('.web-embed-header')?.textContent).toContain('Kitchen Panel');
    expect(container.querySelector('.web-embed-header')?.textContent).toContain('Swipe bar or edges to turn page');

    const iframe = container.querySelector('iframe');
    expect(iframe?.getAttribute('src')).toBe('https://ha.example.local/lovelace');
    expect(iframe?.getAttribute('title')).toBe('Kitchen Panel');
    expect(iframe?.getAttribute('allow')).toBe('fullscreen; autoplay');

    expect(container.querySelector('.web-embed-edge-left')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.web-embed-edge-right')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('uses default header and iframe titles when title is omitted', () => {
    seedWidget(
      'embed-default',
      widgetMeta('web-embed', { url: 'https://example.org/board' }, [2, 2]),
      {},
      'healthy',
    );

    const { container } = render(<WebEmbedWidget id="embed-default" type="web-embed" />);
    expect(container.querySelector('.web-embed-header')?.textContent).toContain('Home Assistant');
    expect(container.querySelector('iframe')?.getAttribute('title')).toBe('Embedded Dashboard');
  });

  it('renders a fallback message instead of an empty iframe when url is missing', () => {
    seedWidget('embed-empty', widgetMeta('web-embed', { url: '   ', title: 123 }, [2, 2]), {}, 'healthy');

    const { container } = render(<WebEmbedWidget id="embed-empty" type="web-embed" />);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('No embed URL configured.');
    expect(container.querySelector('.web-embed-header')?.textContent).toContain('Home Assistant');
  });

  it('integrates with WidgetHost without duplicating data-widget-id', async () => {
    seedWidget('embed-host', widgetMeta('web-embed', { url: 'https://example.org/dash' }, [3, 2]), {}, 'healthy');

    const { container } = render(<WidgetHost id="embed-host" origin={[0, 0]} dimensions={[3, 2]} />);
    await waitFor(() => {
      expect(container.querySelector('.widget-web-embed iframe')).not.toBeNull();
    });
    expect(container.querySelectorAll('[data-widget-id]')).toHaveLength(1);
  });
});
