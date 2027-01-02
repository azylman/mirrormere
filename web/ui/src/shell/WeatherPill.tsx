import { Card } from '@azylman/aerial-ui/card';
import { Text } from '@azylman/aerial-ui/text';
import { useHeader } from '../store/hooks';
import { WeatherIcon } from '../widgets/weather-forecast/WeatherIcon';

const WEATHER_DESC_MAP: Record<string, string> = {
  'weather-sunny': 'Sunny & Mild',
  'weather-clear-night': 'Clear',
  'weather-partly-cloudy': 'Partly Cloudy',
  'weather-night-partly-cloudy': 'Partly Cloudy',
  'weather-cloudy': 'Overcast',
  'weather-fog': 'Misty & Foggy',
  'weather-rainy': 'Light Rain',
  'weather-pouring': 'Heavy Rain',
  'weather-snowy': 'Snow Showers',
  'weather-snowy-rainy': 'Rain & Snow',
  'weather-lightning': 'Thunderstorm',
  'weather-lightning-rainy': 'Severe Storm',
};

const KNOWN_WEATHER_ICONS = new Set([
  'weather-sunny',
  'weather-clear-night',
  'weather-partly-cloudy',
  'weather-night-partly-cloudy',
  'weather-cloudy',
  'weather-fog',
  'weather-rainy',
  'weather-pouring',
  'weather-snowy',
  'weather-snowy-rainy',
  'weather-lightning',
  'weather-lightning-rainy',
]);

export function WeatherPill() {
  const header = useHeader();
  const weather = header.weather;

  const tempText =
    weather?.temperature !== undefined
      ? `${Math.round(weather.temperature)}°${(weather.units || '°').replace('°', '')}`
      : '--°';

  const conditionToken = weather?.icon || weather?.condition || '';
  const customDesc = weather?.description;

  let descText = 'Sunny & Mild';
  if (weather) {
    const tokenDesc = WEATHER_DESC_MAP[conditionToken];
    const conditionDesc = weather.condition ? WEATHER_DESC_MAP[weather.condition] : undefined;
    if (customDesc) {
      descText = customDesc;
    } else if (tokenDesc) {
      descText = tokenDesc;
    } else if (conditionDesc) {
      descText = conditionDesc;
    } else if (weather.condition && weather.condition !== conditionToken) {
      descText = weather.condition;
    } else {
      const isNight =
        conditionToken.includes('night') ||
        (weather.condition ? weather.condition.toLowerCase().includes('night') : false);
      descText = isNight ? 'Clear' : (weather.condition || 'Clear Sky');
    }
  }

  const iconKey =
    conditionToken && KNOWN_WEATHER_ICONS.has(conditionToken)
      ? conditionToken
      : conditionToken.includes('night')
        ? 'weather-clear-night'
        : 'weather-partly-cloudy';

  return (
    <div className="header-weather flex items-center" id="header-weather">
      <Card
        className="pill-badge weather-pill"
        id="weather-pill"
        padding="none"
      >
        <div className="flex min-w-0 flex-row items-center gap-3.5 px-3.5 py-2">
          <span
            className="weather-condition inline-flex shrink-0 items-center justify-center"
            id="weather-condition"
            aria-hidden="true"
            title={conditionToken || undefined}
          >
            <WeatherIcon name={iconKey} size={26} />
          </span>
          <div className="weather-details flex min-w-0 flex-col justify-center" id="weather-details">
            <div className="weather-primary-row flex items-baseline gap-2">
              <Text as="span" size="lg" weight="semibold" tabular className="weather-temp whitespace-nowrap" id="weather-temp">
                {tempText}
              </Text>
            </div>
            <Text as="span" size="xs" weight="bold" tone="ok" truncate className="weather-desc" id="weather-desc">
              {descText}
            </Text>
          </div>
        </div>
      </Card>
    </div>
  );
}
