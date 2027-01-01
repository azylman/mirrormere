import { Text } from '@azylman/aerial-ui/text';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Embedded web dashboard widget with a swipe-handle header bar and side edge rails.
 * Outer .widget-card is owned and styled by WidgetHost.
 */
export function WebEmbedWidget({ id, type }: WidgetComponentProps) {
  const entry = useWidget(id);
  const config = entry.meta?.config;
  const url = nonEmptyString(config?.url);
  const customTitle = nonEmptyString(config?.title);
  const headerTitle = customTitle || 'Home Assistant';
  const iframeTitle = customTitle || 'Embedded Dashboard';

  return (
    <div className="widget-web-embed flex h-full min-h-0 w-full flex-col overflow-hidden" data-widget-type={type}>
      <div className="web-embed-header flex shrink-0 select-none touch-none items-center justify-between border-b border-border bg-surface-muted px-3.5 py-2">
        <Text as="span" size="sm" weight="semibold" truncate>{headerTitle}</Text>
        <div className="shrink-0 pl-2">
          <Text as="span" size="xs" tone="muted">Swipe bar or edges to turn page</Text>
        </div>
      </div>
      <div className="web-embed-body relative flex min-h-0 w-full flex-1">
        <div
          className="web-embed-edge-rail web-embed-edge-left absolute inset-y-0 left-0 z-[var(--ae-z-sticky)] w-7 select-none touch-none"
          aria-hidden="true"
        />
        {url ? (
          <iframe
            src={url}
            title={iframeTitle}
            className="h-full w-full flex-1 border-0 bg-transparent"
            allow="fullscreen; autoplay"
          />
        ) : (
          <div className="flex flex-1 items-center justify-center p-4">
            <Text as="div" size="sm" tone="muted">
              No embed URL configured.
            </Text>
          </div>
        )}
        <div
          className="web-embed-edge-rail web-embed-edge-right absolute inset-y-0 right-0 z-[var(--ae-z-sticky)] w-7 select-none touch-none"
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
