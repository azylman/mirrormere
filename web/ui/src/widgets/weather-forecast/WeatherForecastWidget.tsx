import { Badge } from '@azylman/aerial-ui/badge';
import { Banner } from '@azylman/aerial-ui/banner';
import { Card } from '@azylman/aerial-ui/card';
import { Heading } from '@azylman/aerial-ui/heading';
import { Icon, MaskIcon } from '@azylman/aerial-ui/icon';
import { IconBadge } from '@azylman/aerial-ui/icon-badge';
import { Spinner } from '@azylman/aerial-ui/spinner';
import { Text } from '@azylman/aerial-ui/text';
import dropletUrl from '../../assets/icons/droplet.svg';
import windUrl from '../../assets/icons/wind.svg';
import { useEffect, useState, type CSSProperties } from 'react';
import {
  DEFAULT_SCHOOL_DAY_THRESHOLDS, type DailyWeatherManifest, type DaypartSlot, type SchoolDayThresholds,
  formatSlotForecastSummary, resolveBirthdayOverride, resolveBirthdayPackSpriteUrl,
  resolveCharacterPackSpriteUrl, resolveClothingConditionState, resolveClothingOutfitLabel,
  resolveDailyManifestSpriteUrl, resolveSchoolDayTargetDate, resolveUSHolidaySpriteUrl,
  selectDailyVariantIndex,
} from './schoolDayPack';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import { todayPrecipProb } from '../format';
import { WeatherIcon } from './WeatherIcon';
import { WeatherHourlyGraph } from './WeatherHourlyGraph';

interface SlotWeatherInfo { temp: number; precipProb: number; icon: string; }
interface SchoolDaySlotItem {
  slot: DaypartSlot; displayLabel: string; isTomorrow: boolean; temp: number;
  state: string; outfitLabel: string; forecastSummary: string; spriteUrl: string;
  birthdayBanner?: string | undefined;
  styleLabel?: string | undefined;
}
const DAYPART_SLOTS: DaypartSlot[] = ['morning', 'afternoon', 'evening'];
const SLOT_TIME_AFTER_CLASS: Record<DaypartSlot, string> = { morning: "after:content-['_·_8_AM']", afternoon: "after:content-['_·_2_PM']", evening: "after:content-['_·_6_PM']" };

function resolveLocationName(config?: Record<string, unknown>, data?: Record<string, unknown>): string {
  for (const c of [config?.name, config?.location_name, data?.location, data?.Location]) {
    if (typeof c === 'string' && c.trim() !== '') return c.trim();
  }
  return '';
}
function extractCurrentCandidate(data?: Record<string, unknown>): Record<string, unknown> | undefined {
  const candidate = data?.current ?? data?.Current ?? (data?.temperature !== undefined ? data : undefined);
  return candidate && typeof candidate === 'object' && !Array.isArray(candidate) ? (candidate as Record<string, unknown>) : undefined;
}
function extractTemperature(current?: Record<string, unknown>): { roundedTemp: number; tempUnit: string } {
  const rawTemp = current?.temperature ?? current?.Temperature ?? current?.temp ?? current?.Temp;
  const numTemp = typeof rawTemp === 'number' ? rawTemp : Number(rawTemp) || 0;
  const roundedTemp = Math.sign(numTemp) * Math.round(Math.abs(numTemp)) || 0;
  const units = (current?.units ?? current?.Units) as Record<string, unknown> | undefined;
  const tempUnit = String(units?.temperature ?? units?.Temperature ?? '°');
  return { roundedTemp, tempUnit };
}

function extractDailyRange(data?: Record<string, unknown>): { hasDaily: boolean; maxTemp: number; minTemp: number } {
  const daily = (data?.daily ?? data?.Daily) as unknown[] | undefined;
  const today = Array.isArray(daily) && daily.length > 0 && typeof daily[0] === 'object'
    ? (daily[0] as Record<string, unknown>) : undefined;
  const rawMax = today?.temp_max ?? today?.TempMax ?? today?.max_temp ?? today?.MaxTemp;
  const rawMin = today?.temp_min ?? today?.TempMin ?? today?.min_temp ?? today?.MinTemp;
  const hasDaily = rawMax !== undefined && rawMin !== undefined;
  const maxTemp = hasDaily ? Math.sign(Number(rawMax) || 0) * Math.round(Math.abs(Number(rawMax) || 0)) || 0 : 0;
  const minTemp = hasDaily ? Math.sign(Number(rawMin) || 0) * Math.round(Math.abs(Number(rawMin) || 0)) || 0 : 0;
  return { hasDaily, maxTemp, minTemp };
}

function extractWindAndHumidity(current?: Record<string, unknown>): {
  humidity: string; windSpeed: number; windUnit: string;
} {
  const rawHumidity = current?.humidity ?? current?.Humidity;
  const humidity = rawHumidity !== undefined ? `${String(rawHumidity)}%` : '--%';
  const rawWind = current?.wind_speed ?? current?.WindSpeed ?? current?.wind ?? current?.Wind;
  const windSpeed = Math.sign(Number(rawWind) || 0) * Math.round(Math.abs(Number(rawWind) || 0)) || 0;
  const units = (current?.units ?? current?.Units) as Record<string, unknown> | undefined;
  const windUnit = String(units?.wind_speed ?? units?.WindSpeed ?? 'mph');
  return { humidity, windSpeed, windUnit };
}

function extractSchoolDayConfig(config?: Record<string, unknown>): {
  characterPack: string; variantsPerState: number; thresholds: SchoolDayThresholds; assetsBase: string;
} {
  const rawPack = typeof config?.character_pack === 'string' ? config.character_pack.trim() : '';
  const characterPack = rawPack && rawPack.toLowerCase() !== 'none'
    ? rawPack.replace(/[^a-zA-Z0-9_-]/g, '') : 'ghibli_school_day';
  const variantsPerState = typeof config?.variants_per_state === 'number' && config.variants_per_state >= 1
    ? Math.floor(config.variants_per_state) : 5;
  const numOr = (val: unknown, fallback: number) => (typeof val === 'number' ? val : fallback);
  const thresholds: SchoolDayThresholds = {
    rainThresholdPct: numOr(config?.rain_threshold_pct, DEFAULT_SCHOOL_DAY_THRESHOLDS.rainThresholdPct),
    coldMaxF: numOr(config?.cold_max_f, DEFAULT_SCHOOL_DAY_THRESHOLDS.coldMaxF),
    coolMaxF: numOr(config?.cool_max_f, DEFAULT_SCHOOL_DAY_THRESHOLDS.coolMaxF),
    warmMaxF: numOr(config?.warm_max_f, DEFAULT_SCHOOL_DAY_THRESHOLDS.warmMaxF),
  };
  const rawBase = typeof config?.assets_base === 'string' ? config.assets_base.trim() : '';
  const assetsBase = rawBase || '/static/ui/assets/weather-packs';
  return { characterPack, variantsPerState, thresholds, assetsBase };
}

function findExplicitSlot(slot: DaypartSlot, data?: Record<string, unknown>): SlotWeatherInfo | undefined {
  const slots = data?.slots as Record<string, Record<string, unknown>> | undefined;
  const slotObj = slots?.[slot] ?? (data?.[slot] as Record<string, unknown> | undefined);
  if (!slotObj) return undefined;
  return {
    temp: Math.round(Number(slotObj.temp ?? slotObj.temperature ?? 0)),
    precipProb: Math.round(Number(slotObj.precip_prob ?? slotObj.precip ?? 0)),
    icon: String(slotObj.icon ?? 'weather-sunny'),
  };
}

function filterHourlyByDate(hourly: unknown[], targetDateStr?: string): unknown[] {
  if (!targetDateStr) return hourly;
  const matching = hourly.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    const h = item as Record<string, unknown>;
    return String(h.time ?? h.Time ?? '').startsWith(targetDateStr);
  });
  return matching.length > 0 ? matching : hourly;
}

function findBestHourlySlot(slot: DaypartSlot, hourly: unknown[], targetDateStr?: string): SlotWeatherInfo {
  const pool = filterHourlyByDate(hourly, targetDateStr);
  const targetHour = slot === 'morning' ? 8 : slot === 'afternoon' ? 14 : 18;
  let bestItem: Record<string, unknown> | undefined;
  let bestDiff = Infinity;

  for (const item of pool) {
    if (!item || typeof item !== 'object') continue;
    const h = item as Record<string, unknown>;
    const hourDigits = (/(?:T|\s|^)(\d{1,2}):/.exec(String(h.time ?? h.Time ?? '')))?.[1];
    if (hourDigits) {
      const diff = Math.abs(parseInt(hourDigits, 10) - targetHour);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestItem = h;
      }
    }
  }

  if (!bestItem) {
    const idx = slot === 'morning' ? 0 : slot === 'afternoon' ? Math.floor(pool.length / 2) : pool.length - 1;
    bestItem = (pool[idx] ?? {}) as Record<string, unknown>;
  }

  return {
    temp: Math.round(Number(bestItem.temp ?? bestItem.Temp ?? 0)),
    precipProb: Math.round(Number(bestItem.precip_prob ?? bestItem.PrecipProb ?? 0)),
    icon: String(bestItem.icon ?? bestItem.Icon ?? 'weather-partly-cloudy'),
  };
}

function selectDailyEntry(daily?: unknown[], isTomorrow?: boolean): Record<string, unknown> | undefined {
  if (!Array.isArray(daily) || daily.length === 0) return undefined;
  const targetIdx = isTomorrow && daily.length > 1 ? 1 : 0;
  const candidate = daily[targetIdx];
  return candidate && typeof candidate === 'object' ? (candidate as Record<string, unknown>) : undefined;
}

function fallbackSlotWeather(
  slot: DaypartSlot, data?: Record<string, unknown>, current?: Record<string, unknown>,
  daily?: unknown[], isTomorrow?: boolean,
): SlotWeatherInfo {
  const curTemp = Number(current?.temperature ?? current?.Temperature ?? 0) || 0;
  const dayEntry = selectDailyEntry(daily, isTomorrow);
  const rawMax = dayEntry?.temp_max ?? dayEntry?.TempMax;
  const rawMin = dayEntry?.temp_min ?? dayEntry?.TempMin;
  const hasDaily = rawMax !== undefined && rawMin !== undefined;
  const maxTemp = hasDaily ? Number(rawMax) : curTemp;
  const minTemp = hasDaily ? Number(rawMin) : curTemp;
  const temp = hasDaily
    ? (slot === 'morning' ? minTemp : slot === 'afternoon' ? maxTemp : (minTemp + maxTemp) / 2)
    : curTemp;
  return {
    temp: Math.round(temp),
    precipProb: todayPrecipProb(data),
    icon: String(current?.icon ?? current?.Icon ?? 'weather-partly-cloudy'),
  };
}

function resolveSlotWeather(
  slot: DaypartSlot, data?: Record<string, unknown>, current?: Record<string, unknown>,
  daily?: unknown[], hourly?: unknown[], targetDateStr?: string, isTomorrow?: boolean,
): SlotWeatherInfo {
  const explicit = findExplicitSlot(slot, data);
  if (explicit) return explicit;
  if (Array.isArray(hourly) && hourly.length > 0) {
    return findBestHourlySlot(slot, hourly, isTomorrow ? targetDateStr : undefined);
  }
  return fallbackSlotWeather(slot, data, current, daily, isTomorrow);
}

function buildSchoolDaySlots(
  data: Record<string, unknown> | undefined, current: Record<string, unknown> | undefined,
  daily: unknown[] | undefined, hourly: unknown[] | undefined,
  config: Record<string, unknown> | undefined, timestamp?: string,
  dailyManifest?: DailyWeatherManifest | null,
): SchoolDaySlotItem[] {
  const { characterPack, variantsPerState, thresholds, assetsBase } = extractSchoolDayConfig(config);
  const { dateStr, isTomorrow } = resolveSchoolDayTargetDate(config, timestamp);
  const birthday = resolveBirthdayOverride(dateStr, config?.birthdays);
  const enableHolidays = Boolean(config?.holidays);

  const manifestAppliesForDate = Boolean(
    dailyManifest &&
    dateStr &&
    typeof dailyManifest.target_date === 'string' &&
    dailyManifest.target_date.trim() === dateStr.trim(),
  );

  const rawStyleLabel = typeof dailyManifest?.style_label === 'string' ? dailyManifest.style_label.trim() : '';
  const rawThemeTitle = typeof dailyManifest?.theme_title === 'string' ? dailyManifest.theme_title.trim() : '';
  const manifestStyleLabel = manifestAppliesForDate
    ? (rawStyleLabel || rawThemeTitle || undefined)
    : undefined;

  return DAYPART_SLOTS.map((slot) => {
    const info = resolveSlotWeather(slot, data, current, daily, hourly, dateStr, isTomorrow);
    const state = resolveClothingConditionState(info.temp, info.precipProb, info.icon, slot, thresholds);
    const variantIndex = selectDailyVariantIndex(dateStr, slot, variantsPerState);

    let spriteUrl: string;
    let slotStyleLabel: string | undefined;

    if (birthday) {
      spriteUrl = resolveBirthdayPackSpriteUrl(characterPack, birthday.key, slot, assetsBase);
      slotStyleLabel = undefined;
    } else {
      const holidaySprite = enableHolidays
        ? resolveUSHolidaySpriteUrl(characterPack, state, dateStr, assetsBase) : undefined;
      const manifestSprite = manifestAppliesForDate
        ? resolveDailyManifestSpriteUrl(characterPack, dailyManifest, dateStr, slot, assetsBase) : undefined;

      if (holidaySprite) {
        if (dailyManifest?.allow_on_holiday && manifestSprite) {
          spriteUrl = manifestSprite;
          slotStyleLabel = manifestStyleLabel;
        } else {
          spriteUrl = holidaySprite;
          slotStyleLabel = undefined;
        }
      } else if (manifestSprite) {
        spriteUrl = manifestSprite;
        slotStyleLabel = manifestStyleLabel;
      } else {
        spriteUrl = resolveCharacterPackSpriteUrl(characterPack, state, variantIndex, dateStr, false, assetsBase);
        slotStyleLabel = undefined;
      }
    }

    const baseOutfitLabel = resolveClothingOutfitLabel(state);
    const outfitLabel = birthday ? `${birthday.outfitLabel} · ${baseOutfitLabel}` : baseOutfitLabel;
    const forecastSummary = formatSlotForecastSummary(info.icon, info.precipProb);
    const displayLabel = isTomorrow ? `tomorrow ${slot}` : slot;
    return {
      slot, displayLabel, isTomorrow, temp: info.temp, state,
      outfitLabel, forecastSummary, spriteUrl, birthdayBanner: birthday?.bannerLabel,
      styleLabel: slotStyleLabel,
    };
  });
}

interface WeatherCurrentHeaderProps {
  locationName: string; hasCurrent: boolean; conditionText: string; iconName: string;
  roundedTemp: number; tempUnit: string; hasDaily: boolean; maxTemp: number; minTemp: number;
}

function renderCurrentHeader(props: WeatherCurrentHeaderProps) {
  const { locationName, hasCurrent, conditionText, iconName, roundedTemp, tempUnit, hasDaily, maxTemp, minTemp } = props;
  return (
    <div className="weather-header flex items-center justify-between gap-2 min-w-0 pb-3 border-b border-border mb-1.5 shrink-0 group-has-[.weather-school-day-strip]/weather:hidden">
      <div className="weather-header-left flex items-center gap-3 min-w-0">
        <IconBadge tone="warn" size="md" className="weather-icon-badge shrink-0" title={conditionText} aria-hidden="true">
          <WeatherIcon name={iconName} size={20} />
        </IconBadge>
        <div className="weather-header-titles flex flex-col min-w-0">
          {locationName ? (
            <Heading level={2} size="md" truncate className="weather-location-name m-0">{locationName}</Heading>
          ) : (
            <Heading level={2} size="md" truncate className="weather-header-title m-0">Weather</Heading>
          )}
          <Text as="span" size="sm" weight="semibold" tone="muted" truncate className="weather-condition-text">{conditionText || 'Forecast'}</Text>
        </div>
      </div>

      {hasCurrent && (
        <div className="weather-header-right text-right flex flex-col items-end shrink-0 leading-none">
          <Heading as="div" size="3xl" className="weather-temp-main weather-current-main tabular-nums" title={conditionText}>
            {roundedTemp}{tempUnit}
          </Heading>
          {hasDaily && <Text as="div" size="xs" weight="bold" tone="muted" tabular className="weather-temp-range mt-1">H: {maxTemp}° • L: {minTemp}°</Text>}
        </div>
      )}
    </div>
  );
}

function renderSchoolDayStrip(slots: SchoolDaySlotItem[], shadowOpacity?: number) {
  const isTomorrow = slots[0]?.isTomorrow ?? false;
  const stripStyle = shadowOpacity !== undefined ? ({ '--weather-scrim-opacity': String(shadowOpacity) } as CSSProperties) : undefined;
  const activeStyleLabel = slots.find((s) => s.styleLabel)?.styleLabel;
  return (
    <div className="weather-school-day-strip grid grid-cols-3 gap-2 w-full h-full min-w-0 items-stretch p-1.5" data-day={isTomorrow ? 'tomorrow' : 'today'} style={stripStyle}>
      {slots.map((item) => (
        <Card
          key={item.slot} variant="recessed" padding="none" render={<article aria-label={`${item.displayLabel} forecast`} />}
          className={`weather-school-day-slot weather-school-day-slot-${item.slot} contain-layout contain-paint`}
          data-slot={item.slot} data-day={item.isTomorrow ? 'tomorrow' : 'today'} data-birthday={item.birthdayBanner ? 'true' : undefined}
        >
          <div className={`relative flex size-full min-w-0 flex-col justify-between items-start px-4 py-3.5 bg-media-scrim${item.birthdayBanner ? ' ring-2 ring-inset ring-warn' : ''}`}>
            <img className="weather-school-day-sprite absolute inset-0 w-full h-full object-cover object-right rounded-none" src={item.spriteUrl} alt="" />
            <div className="pointer-events-none absolute inset-0 bg-linear-to-r from-media-scrim to-transparent" style={shadowOpacity !== undefined ? { opacity: shadowOpacity } : undefined} aria-hidden="true" />
            <Text as="span" size="sm" weight="bold" tone="media" uppercase className={`weather-school-day-name weather-school-day-slot-name relative max-w-full truncate ${SLOT_TIME_AFTER_CLASS[item.slot]}`}>{item.displayLabel}</Text>
            {item.birthdayBanner && <Badge tone="media" className="weather-school-day-birthday-badge relative mt-0.5 max-w-full truncate">{item.birthdayBanner}</Badge>}
            {activeStyleLabel && item.slot === 'evening' && <Badge tone="media" className="weather-school-day-style-badge absolute top-2.5 right-3 pointer-events-none max-w-[calc(100%-1.5rem)] truncate">{activeStyleLabel}</Badge>}
            <Heading as="span" size="3xl" tone="media" className="weather-school-day-temp relative mb-auto tabular-nums">{item.temp}°</Heading>
            <span className="weather-school-day-state weather-school-day-condition hidden">{item.state}</span>
            <div className="weather-school-day-copy relative flex flex-col justify-end self-start min-w-0 max-w-[58%] gap-0.5 mt-auto">
              <Text as="span" size="base" weight="bold" tone="media" className="weather-school-day-outfit break-words">{item.outfitLabel}</Text>
              <Text as="span" size="sm" weight="bold" tone="media" className="weather-school-day-forecast break-words">{item.forecastSummary}</Text>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

interface WeatherHourlySectionProps { hourly?: unknown[] | undefined; widgetId: string; }

function renderHourlySection({ hourly, widgetId }: WeatherHourlySectionProps) {
  const hasHourly = Array.isArray(hourly) && hourly.length > 0;
  return (
    <div className="weather-container weather-hero weather-Hero flex flex-col flex-1 min-h-0 w-full justify-center items-stretch m-0 overflow-hidden group-has-[.weather-school-day-strip]/weather:hidden">
      {hasHourly ? (
        <div className="weather-hourly-timeline flex flex-1 min-h-0 w-full h-full items-center overflow-hidden p-0 touch-pan-y">
          <WeatherHourlyGraph hourly={hourly} widgetId={widgetId} />
        </div>
      ) : (
        <div className="weather-empty flex flex-col items-center justify-center flex-1 gap-1.5">
          <IconBadge tone="neutral" size="sm" className="empty-icon mb-1" aria-hidden="true">
            <Icon name="sun" size={16} />
          </IconBadge>
          <Text as="span" size="base" weight="bold" className="empty-title">No hourly forecast available</Text>
        </div>
      )}
    </div>
  );
}

interface WeatherMicroStatsProps { humidity: string; windSpeed: number; windUnit: string; precipProb: number; }

function renderMicroStats({ humidity, windSpeed, windUnit, precipProb }: WeatherMicroStatsProps) {
  return (
    <div className="weather-micro-stats flex flex-wrap items-center justify-between gap-x-3 gap-y-1 min-w-0 pt-2.5 border-t border-border mt-auto shrink-0 group-has-[.weather-school-day-strip]/weather:hidden">
      <Text as="span" size="sm" weight="bold" tone="muted" className="weather-meta-stat weather-meta-humidity inline-flex items-center gap-1.5" title={`Humidity: ${humidity}`} aria-label={`Humidity: ${humidity}`}>
        <span className="inline-flex shrink-0 opacity-85" aria-hidden="true"><MaskIcon src={dropletUrl} size={16} className="weather-meta-icon" /></span>
        <span>{humidity}</span>
      </Text>
      <Text as="span" size="sm" weight="bold" tone="muted" className="weather-meta-stat weather-meta-wind inline-flex items-center gap-1.5" title={`Wind: ${windSpeed} ${windUnit}`} aria-label={`Wind: ${windSpeed} ${windUnit}`}>
        <span className="inline-flex shrink-0 opacity-85" aria-hidden="true"><MaskIcon src={windUrl} size={16} className="weather-meta-icon" /></span>
        <span>{windSpeed} {windUnit}</span>
      </Text>
      <Text as="span" size="sm" weight="bold" tone="info" className="weather-meta-stat weather-meta-precip inline-flex items-center gap-1.5" title={`Precipitation: ${precipProb}%`} aria-label={`Precipitation: ${precipProb}%`}>
        <span className="inline-flex shrink-0 opacity-85" aria-hidden="true"><Icon name="umbrella" size={16} className="weather-meta-icon" /></span>
        <span>{precipProb}%</span>
      </Text>
    </div>
  );
}

/**
 * Native React widget component for weather forecasts.
 * Ports widgets/weather-forecast/views/widget.html.
 */
export function WeatherForecastWidget({ id }: WidgetComponentProps) {
  const entry = useWidget(id);
  const config = entry.meta?.config;
  const data = entry.data as Record<string, unknown> | undefined;
  const isError = entry.state === 'error';

  const [dailyManifest, setDailyManifest] = useState<DailyWeatherManifest | null>(null);

  const current = extractCurrentCandidate(data);
  const hasCurrent = Boolean(current);

  const locationName = resolveLocationName(config, data);
  const showHeader = Boolean(locationName || hasCurrent);

  const conditionText = hasCurrent ? String(current?.condition_text ?? current?.ConditionText ?? '') : '';
  const iconName = hasCurrent ? String(current?.icon ?? current?.Icon ?? '') : 'weather-partly-cloudy';

  const { roundedTemp, tempUnit } = extractTemperature(current);
  const { hasDaily, maxTemp, minTemp } = extractDailyRange(data);
  const { humidity, windSpeed, windUnit } = extractWindAndHumidity(current);
  const precipProb = todayPrecipProb(data);
  const hourly = (data?.hourly ?? data?.Hourly) as unknown[] | undefined;
  const daily = (data?.daily ?? data?.Daily) as unknown[] | undefined;

  const isSchoolDay = config?.mode === 'school-day';
  const { characterPack, assetsBase } = extractSchoolDayConfig(config);

  useEffect(() => {
    if (!isSchoolDay) return;
    let isMounted = true;
    let abortController: AbortController | null = null;

    const fetchManifest = async () => {
      abortController?.abort();
      abortController = new AbortController();
      try {
        const res = await fetch(`${assetsBase}/${characterPack}/daily_manifest.json`, {
          signal: abortController.signal,
        });
        if (!res.ok) {
          if (isMounted) setDailyManifest(null);
          return;
        }
        const manifestData = (await res.json()) as DailyWeatherManifest | null;
        if (isMounted) {
          if (manifestData && typeof manifestData.target_date === 'string') {
            setDailyManifest({
              ...manifestData,
              style_label: typeof manifestData.style_label === 'string' ? manifestData.style_label : undefined,
              theme_title: typeof manifestData.theme_title === 'string' ? manifestData.theme_title : undefined,
            });
          } else {
            setDailyManifest(null);
          }
        }
      } catch (err: unknown) {
        if (isMounted && (err as { name?: string }).name !== 'AbortError') {
          setDailyManifest(null);
        }
      }
    };

    void fetchManifest();
    const intervalId = setInterval(() => {
      void fetchManifest();
    }, 5 * 60 * 1000);
    return () => {
      isMounted = false;
      abortController?.abort();
      clearInterval(intervalId);
    };
  }, [isSchoolDay, characterPack, assetsBase]);

  const rawShadow = config?.shadow_opacity;
  const shadowOpacity =
    typeof rawShadow === 'number' && rawShadow >= 0 && rawShadow <= 1 ? rawShadow : undefined;
  const schoolDaySlots = isSchoolDay
    ? buildSchoolDaySlots(data, current, daily, hourly, config, entry.timestamp, dailyManifest)
    : [];

  return (
    <div className="widget-weather group/weather flex flex-col flex-1 justify-between min-h-0 min-w-0 w-full h-full overflow-hidden has-[.weather-school-day-strip]:block has-[.weather-school-day-strip]:p-0">
      {isError && (
        <Banner tone="danger" role="alert" icon={<Icon name="warning" size={16} className="error-icon" />} className="widget-error-banner mb-1.5 shrink-0">
          Widget Error
        </Banner>
      )}

      {showHeader && renderCurrentHeader({
        locationName, hasCurrent, conditionText, iconName, roundedTemp, tempUnit, hasDaily, maxTemp, minTemp,
      })}

      {hasCurrent ? (
        <>
          {isSchoolDay && renderSchoolDayStrip(schoolDaySlots, shadowOpacity)}
          {renderHourlySection({ hourly, widgetId: id })}
          {renderMicroStats({ humidity, windSpeed, windUnit, precipProb })}
        </>
      ) : (
        <div role="status" className="weather-loading flex items-center justify-center flex-1 gap-2">
          <Spinner size="sm" aria-hidden="true" />
          <Text as="span" size="sm" tone="muted">Loading weather forecast...</Text>
        </div>
      )}
    </div>
  );
}
