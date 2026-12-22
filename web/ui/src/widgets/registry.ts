import { lazy, type ComponentType } from 'react';
import { LegacyWidget } from './LegacyWidget';

/** Props every widget component receives from WidgetHost. */
export interface WidgetComponentProps {
  id: string;
  type: string;
}

const modules = import.meta.glob<Record<string, ComponentType<WidgetComponentProps>>>('./*/*Widget.tsx');

/**
 * Widget type -> lazy component. Automatically discovered from widget files so each widget's
 * JS and CSS emit as separate on-demand chunks.
 * A type missing from the map renders through LEGACY_WIDGET_FALLBACK.
 */
export const WIDGET_COMPONENTS: Readonly<Record<string, ComponentType<WidgetComponentProps>>> = Object.fromEntries(
  Object.entries(modules).flatMap(([path, load]) => {
    // Glob keys are always './<type>/<Name>Widget.tsx'; the component is the export named after the file.
    const [, type, file] = path.split('/');
    const exportName = file ? file.slice(0, -4) : undefined;
    if (!type || !exportName) return [];
    const LazyWidget = lazy(async () => {
      const mod = await load();
      const component = mod[exportName];
      if (!component) {
        throw new Error(`mirrormere: widget module ${path} missing export ${exportName}`);
      }
      return { default: component };
    });
    return [[type, LazyWidget] as const];
  })
);

/**
 * Renders any type with no registered component: a custom or not-yet-ported package, served as
 * its legacy HTML fragment.
 */
export const LEGACY_WIDGET_FALLBACK: ComponentType<WidgetComponentProps> = LegacyWidget;

export function widgetComponentFor(type: string | undefined): ComponentType<WidgetComponentProps> | undefined {
  if (type === undefined || !Object.prototype.hasOwnProperty.call(WIDGET_COMPONENTS, type)) return undefined;
  return WIDGET_COMPONENTS[type];
}
