import type { LatLng } from '../../../shared/geometry.js';

export interface RouteResult {
  distanceKm: number;
  durationMinutes: number;
  coords: LatLng[];
}

export interface IRouterProvider {
  readonly name: string;
  route(waypoints: LatLng[]): Promise<RouteResult>;
}

export interface WeatherCoordinate {
  lat: number;
  lng: number;
}

export interface HourlyForecastPoint {
  timeIso: string;
  precipitationMm: number;
  windSpeedKmh: number;
  windGustsKmh: number;
  weatherCode: number;
}

export interface DailyClimatePoint {
  date: string;
  tempMaxC: number;
  tempMinC: number;
  precipitationSumMm: number;
  windGustsMaxKmh: number;
  weatherCode: number;
}

export interface RawWeatherReading {
  precipitationMm: number | null;
  windSpeedKmh: number | null;
  windGustsKmh?: number | null;
  temperatureC?: number | null;
  humidityPct?: number | null;
  weatherCode: number | null;
  hourlyForecast?: HourlyForecastPoint[];
  dailyClimate?: DailyClimatePoint[];
}

export interface IWeatherProvider {
  readonly name: string;
  fetchCurrentWeather(coords: WeatherCoordinate[]): Promise<RawWeatherReading[]>;
}
