import { MaskIcon } from '@azylman/aerial-ui/icon';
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
  label?: string;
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

const WEATHER_GLYPH_TONES: Readonly<Record<string, string>> = {
  'weather-sunny': 'text-warn',
  'weather-clear-night': 'text-ink-muted',
  'weather-partly-cloudy': 'text-warn',
  'weather-night-partly-cloudy': 'text-ink-muted',
  'weather-cloudy': 'text-ink-muted',
  'weather-fog': 'text-ink-muted',
  'weather-rainy': 'text-info',
  'weather-pouring': 'text-info',
  'weather-snowy': 'text-info',
  'weather-snowy-rainy': 'text-info',
  'weather-lightning': 'text-warn',
  'weather-lightning-rainy': 'text-warn',
};

/**
 * Renders the per-condition weather icon asset inside the hourly graph SVG via foreignObject + MaskIcon.
 */
export function WeatherIconGlyph({ name }: { name?: string | null }) {
  const token = sanitizeWeatherToken(name);
  const toneClass = WEATHER_GLYPH_TONES[token] ?? 'text-ink-muted';
  return (
    <foreignObject width={24} height={24} aria-hidden="true">
      <div className={`flex size-6 items-center justify-center ${toneClass}`}>
        <MaskIcon src={resolveWeatherIconUrl(token)} size={24} />
      </div>
    </foreignObject>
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
  label,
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
      {...(label !== undefined ? { label } : {})}
      className={fullClass}
    />
  );
}
