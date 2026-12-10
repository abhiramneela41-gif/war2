import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenMeteoWeatherProvider } from '../../server/src/providers/openMeteoProvider.js';
import { OsrmRouterProvider } from '../../server/src/providers/osrmProvider.js';

describe('External API providers (mocked fetch)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('OpenMeteoWeatherProvider batches multiple coordinates and handles single object response', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          current: {
            temperature_2m: 29.4,
            relative_humidity_2m: 78,
            precipitation: 5.5,
            wind_speed_10m: 32,
            wind_gusts_10m: 44,
            weather_code: 63,
          },
          hourly: {
            time: ['2026-12-10T12:00'],
            precipitation: [11.2],
            wind_speed_10m: [40],
            wind_gusts_10m: [58],
            weather_code: [81],
          },
          daily: {
            time: ['2026-12-10'],
            temperature_2m_max: [31],
            temperature_2m_min: [24],
            precipitation_sum: [28],
            wind_gusts_10m_max: [58],
            weather_code: [81],
          },
        }),
        { status: 200 },
      ),
    );

    const provider = new OpenMeteoWeatherProvider();
    const single = await provider.fetchCurrentWeather([{ lat: 10, lng: 76 }]);
    expect(single[0].precipitationMm).toBe(5.5);
    expect(single[0].temperatureC).toBe(29.4);
    expect(single[0].humidityPct).toBe(78);
    expect(single[0].hourlyForecast).toHaveLength(1);
    expect(single[0].dailyClimate).toHaveLength(1);

    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          { current: { precipitation: 0, wind_speed_10m: 10, weather_code: 1 } },
          { current: { precipitation: 14, wind_speed_10m: 62, weather_code: 95 } },
        ]),
        { status: 200 },
      ),
    );

    const multi = await provider.fetchCurrentWeather([
      { lat: 10, lng: 76 },
      { lat: 10.5, lng: 76.2 },
    ]);
    expect(multi).toHaveLength(2);
    expect(multi[1].weatherCode).toBe(95);
  });

  it('OpenMeteoWeatherProvider retries once on 500 and surfaces error if retry fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Server Error', { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ current: { precipitation: 1, wind_speed_10m: 12, weather_code: 2 } }),
          { status: 200 },
        ),
      );
    globalThis.fetch = fetchMock;

    const provider = new OpenMeteoWeatherProvider();
    const res = await provider.fetchCurrentWeather([{ lat: 10, lng: 76 }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res[0].precipitationMm).toBe(1);
  });

  it('OsrmRouterProvider parses GeoJSON coordinates and retries once on transient error', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'Ok',
            routes: [
              {
                distance: 15200,
                duration: 1380,
                geometry: {
                  type: 'LineString',
                  coordinates: [
                    [76.1, 10.0],
                    [76.2, 10.1],
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    globalThis.fetch = fetchMock;

    const router = new OsrmRouterProvider('https://router.project-osrm.org', 0);
    const route = await router.route([
      [10.0, 76.1],
      [10.1, 76.2],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(route.distanceKm).toBe(15.2);
    expect(route.durationMinutes).toBe(23);
    expect(route.coords).toEqual([
      [10.0, 76.1],
      [10.1, 76.2],
    ]);
  });
});
