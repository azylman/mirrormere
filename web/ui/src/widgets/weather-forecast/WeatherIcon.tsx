import { Icon, MaskIcon, type IconName } from '@azylman/aerial-ui/icon';
import weatherClearNightUrl from './assets/icons/weather-clear-night.svg';
import weatherCloudyUrl from './assets/icons/weather-cloudy.svg';
import weatherFogUrl from './assets/icons/weather-fog.svg';
import weatherLightningUrl from './assets/icons/weather-lightning.svg';
import weatherNightPartlyCloudyUrl from './assets/icons/weather-night-partly-cloudy.svg';
import weatherPartlyCloudyUrl from './assets/icons/weather-partly-cloudy.svg';
import weatherPouringUrl from './assets/icons/weather-pouring.svg';
import weatherRainyUrl from './assets/icons/weather-rainy.svg';
import weatherSnowyRainyUrl from './assets/icons/weather-snowy-rainy.svg';
import weatherSnowyUrl from './assets/icons/weather-snowy.svg';
import weatherSunnyUrl from './assets/icons/weather-sunny.svg';

export interface WeatherIconProps {
  name?: string | null;
  size?: number;
  className?: string;
}

const WEATHER_ICON_URLS: Readonly<Record<string, string>> = {
  'weather-sunny': weatherSunnyUrl,
  'weather-clear-night': weatherClearNightUrl,
  'weather-partly-cloudy': weatherPartlyCloudyUrl,
  'weather-night-partly-cloudy': weatherNightPartlyCloudyUrl,
  'weather-cloudy': weatherCloudyUrl,
  'weather-fog': weatherFogUrl,
  'weather-rainy': weatherRainyUrl,
  'weather-pouring': weatherPouringUrl,
  'weather-snowy': weatherSnowyUrl,
  'weather-snowy-rainy': weatherSnowyRainyUrl,
  'weather-lightning': weatherLightningUrl,
  'weather-lightning-rainy': weatherLightningUrl,
};

function sanitizeWeatherToken(name?: string | null): string {
  const rawToken = typeof name === 'string' && name.trim() !== '' ? name.trim() : 'weather-cloudy';
  return rawToken.replace(/[^a-z0-9_-]/gi, '') || 'weather-cloudy';
}

const WEATHER_GLYPH_MAP: Readonly<Record<string, { name: IconName; className: string }>> = {
  'weather-sunny': { name: 'sun', className: 'text-warn' },
  'weather-clear-night': { name: 'moon', className: 'text-ink-muted' },
  'weather-partly-cloudy': { name: 'sun', className: 'text-warn' },
  'weather-night-partly-cloudy': { name: 'moon', className: 'text-ink-muted' },
  'weather-cloudy': { name: 'cloud', className: 'text-ink-muted' },
  'weather-fog': { name: 'cloud', className: 'text-ink-muted' },
  'weather-rainy': { name: 'umbrella', className: 'text-info' },
  'weather-pouring': { name: 'umbrella', className: 'text-info' },
  'weather-snowy': { name: 'cloud', className: 'text-info' },
  'weather-snowy-rainy': { name: 'umbrella', className: 'text-info' },
  'weather-lightning': { name: 'bolt', className: 'text-warn' },
  'weather-lightning-rainy': { name: 'bolt', className: 'text-warn' },
};

const DEFAULT_WEATHER_GLYPH = { name: 'cloud' as const, className: 'text-ink-muted' };

/**
 * Renders the canonical @azylman/aerial-ui Icon glyph for a WMO weather condition token.
 */
export function WeatherIconGlyph({ name }: { name?: string | null }) {
  const token = sanitizeWeatherToken(name);
  const glyph = WEATHER_GLYPH_MAP[token] ?? DEFAULT_WEATHER_GLYPH;
  return (
    <g className={glyph.className}>
      <Icon name={glyph.name} size={24} />
    </g>
  );
}

/**
 * Returns the static SVG icon URL for a WMO weather condition token.
 */
function resolveWeatherIconUrl(name?: string | null): string {
  const token = sanitizeWeatherToken(name);
  return WEATHER_ICON_URLS[token] ?? weatherCloudyUrl;
}

/**
 * Theme-adaptive masked SVG icon for WMO condition tokens.
 */
export function WeatherIcon({
  name,
  size = 20,
  className,
}: WeatherIconProps) {
  let s = typeof size === 'number' && !isNaN(size) && size > 0 ? Math.round(size) : 20;
  if (s < 12) s = 12;
  else if (s > 64) s = 64;

  const safeToken = sanitizeWeatherToken(name);
  const baseClass = 'mm-weather-icon mm-icon-' + safeToken;
  const fullClass = className ? `${baseClass} ${className}` : baseClass;

  return (
    <MaskIcon
      src={resolveWeatherIconUrl(safeToken)}
      size={s}
      className={fullClass}
    />
  );
}
