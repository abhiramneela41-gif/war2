import { haversineKm, type LatLng } from '../../../shared/geometry.js';
import type {
  IRouterProvider,
  IWeatherProvider,
  RawWeatherReading,
  RouteResult,
  WeatherCoordinate,
} from './types.js';

/**
 * Deterministic provider used strictly for automated E2E tests (RELIEFSWARM_MOCK_EXTERNAL=1).
 * Never enabled in normal `npm run dev` execution.
 */
export class MockRouterProvider implements IRouterProvider {
  public readonly name = 'TestMockRouter';

  async route(waypoints: LatLng[]): Promise<RouteResult> {
    let distanceKm = 0;
    const coords: LatLng[] = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      distanceKm += haversineKm(a, b) * 1.15;
      if (i === 0) coords.push(a);
      coords.push(
        [(a[0] * 2 + b[0]) / 3, (a[1] * 2 + b[1]) / 3],
        [(a[0] + b[0] * 2) / 3, (a[1] + b[1] * 2) / 3],
        b,
      );
    }
    return {
      distanceKm: Number(distanceKm.toFixed(2)),
      durationMinutes: Number(((distanceKm / 45) * 60).toFixed(1)),
      coords,
    };
  }
}

export class MockWeatherProvider implements IWeatherProvider {
  public readonly name = 'TestMockWeather';

  async fetchCurrentWeather(coords: WeatherCoordinate[]): Promise<RawWeatherReading[]> {
    const now = Date.now();
    return coords.map((_, idx) => ({
      precipitationMm: idx === 0 ? 14.2 : 1.2,
      windSpeedKmh: idx === 0 ? 48 : 18,
      windGustsKmh: idx === 0 ? 68 : 26,
      temperatureC: idx === 0 ? 27.5 : 30.1,
      humidityPct: idx === 0 ? 91 : 74,
      weatherCode: idx === 0 ? 95 : 2,
      hourlyForecast:
        idx === 0
          ? [
              {
                timeIso: new Date(now + 6 * 3600_000).toISOString(),
                precipitationMm: 16.5,
                windSpeedKmh: 52,
                windGustsKmh: 76,
                weatherCode: 95,
              },
            ]
          : [],
      dailyClimate: [
        {
          date: new Date(now).toISOString().slice(0, 10),
          tempMaxC: 31,
          tempMinC: 24,
          precipitationSumMm: idx === 0 ? 65 : 8,
          windGustsMaxKmh: idx === 0 ? 76 : 26,
          weatherCode: idx === 0 ? 95 : 2,
        },
      ],
    }));
  }
}
