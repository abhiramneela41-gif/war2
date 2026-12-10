import type {
  DailyClimatePoint,
  HourlyForecastPoint,
  IWeatherProvider,
  RawWeatherReading,
  WeatherCoordinate,
} from './types.js';

const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';
const TIMEOUT_MS = 10_000;

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'ReliefSwarm/1.0 (Emergency Coordination Prototype)',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

interface OpenMeteoSingleResponse {
  current?: {
    temperature_2m?: number;
    relative_humidity_2m?: number;
    precipitation?: number;
    wind_speed_10m?: number;
    wind_gusts_10m?: number;
    weather_code?: number;
  };
  hourly?: {
    time?: string[];
    precipitation?: Array<number | null>;
    wind_speed_10m?: Array<number | null>;
    wind_gusts_10m?: Array<number | null>;
    weather_code?: Array<number | null>;
  };
  daily?: {
    time?: string[];
    temperature_2m_max?: Array<number | null>;
    temperature_2m_min?: Array<number | null>;
    precipitation_sum?: Array<number | null>;
    wind_gusts_10m_max?: Array<number | null>;
    weather_code?: Array<number | null>;
  };
  error?: boolean;
  reason?: string;
}

function normalizeUtcIso(rawTime: string): string {
  if (rawTime.endsWith('Z')) return rawTime;
  return rawTime.length === 16 ? `${rawTime}:00Z` : `${rawTime}Z`;
}

function parseHourly(hourly?: OpenMeteoSingleResponse['hourly']): HourlyForecastPoint[] {
  if (!hourly || !Array.isArray(hourly.time)) return [];
  const points: HourlyForecastPoint[] = [];
  for (let i = 0; i < hourly.time.length; i++) {
    const rawTime = hourly.time[i];
    if (!rawTime) continue;
    const timeIso = normalizeUtcIso(rawTime);
    points.push({
      timeIso,
      precipitationMm: Number(hourly.precipitation?.[i] ?? 0),
      windSpeedKmh: Number(hourly.wind_speed_10m?.[i] ?? 0),
      windGustsKmh: Number(hourly.wind_gusts_10m?.[i] ?? 0),
      weatherCode: Number(hourly.weather_code?.[i] ?? 0),
    });
  }
  return points;
}

function parseDaily(daily?: OpenMeteoSingleResponse['daily']): DailyClimatePoint[] {
  if (!daily || !Array.isArray(daily.time)) return [];
  const points: DailyClimatePoint[] = [];
  for (let i = 0; i < daily.time.length; i++) {
    const date = daily.time[i];
    if (!date) continue;
    points.push({
      date,
      tempMaxC: Number(daily.temperature_2m_max?.[i] ?? 0),
      tempMinC: Number(daily.temperature_2m_min?.[i] ?? 0),
      precipitationSumMm: Number(daily.precipitation_sum?.[i] ?? 0),
      windGustsMaxKmh: Number(daily.wind_gusts_10m_max?.[i] ?? 0),
      weatherCode: Number(daily.weather_code?.[i] ?? 0),
    });
  }
  return points;
}

export class OpenMeteoWeatherProvider implements IWeatherProvider {
  public readonly name = 'Open-Meteo';

  async fetchCurrentWeather(coords: WeatherCoordinate[]): Promise<RawWeatherReading[]> {
    if (coords.length === 0) return [];

    const lats = coords.map((c) => c.lat.toFixed(5)).join(',');
    const lngs = coords.map((c) => c.lng.toFixed(5)).join(',');
    const url =
      `${OPEN_METEO_URL}?latitude=${lats}&longitude=${lngs}` +
      `&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,wind_gusts_10m,weather_code` +
      `&hourly=precipitation,wind_speed_10m,wind_gusts_10m,weather_code` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max,weather_code` +
      `&forecast_days=7&timezone=UTC`;

    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchWithTimeout(url, TIMEOUT_MS);
        if (res.status === 429) {
          throw new Error('Open-Meteo rate limit exceeded (HTTP 429)');
        }
        if (!res.ok) {
          throw new Error(`Open-Meteo HTTP ${res.status}`);
        }
        const json = (await res.json()) as OpenMeteoSingleResponse | OpenMeteoSingleResponse[];
        const list = Array.isArray(json) ? json : [json];
        if (list.length !== coords.length) {
          throw new Error(`Expected ${coords.length} weather items, got ${list.length}`);
        }

        return list.map((item) => {
          if (item.error) {
            throw new Error(item.reason ?? 'Open-Meteo returned an error');
          }
          return {
            precipitationMm:
              typeof item.current?.precipitation === 'number' ? item.current.precipitation : null,
            windSpeedKmh:
              typeof item.current?.wind_speed_10m === 'number'
                ? item.current.wind_speed_10m
                : null,
            windGustsKmh:
              typeof item.current?.wind_gusts_10m === 'number'
                ? item.current.wind_gusts_10m
                : null,
            temperatureC:
              typeof item.current?.temperature_2m === 'number' ? item.current.temperature_2m : null,
            humidityPct:
              typeof item.current?.relative_humidity_2m === 'number'
                ? item.current.relative_humidity_2m
                : null,
            weatherCode:
              typeof item.current?.weather_code === 'number' ? item.current.weather_code : null,
            hourlyForecast: parseHourly(item.hourly),
            dailyClimate: parseDaily(item.daily),
          };
        });
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('429') || attempt === 1) {
          break;
        }
      }
    }

    if (lastErr instanceof Error && lastErr.name === 'AbortError') {
      throw new Error('Open-Meteo request timed out after 10s');
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }
}
