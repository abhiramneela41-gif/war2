import type { LatLng } from '../../../shared/geometry.js';
import type { IRouterProvider, RouteResult } from './types.js';

const OSRM_BASE_URL = 'https://router.project-osrm.org';
const TIMEOUT_MS = 10_000;

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'ReliefSwarm/1.0 (Non-commercial Emergency Prototype)',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

interface OsrmResponse {
  code: string;
  message?: string;
  routes?: Array<{
    distance: number; // meters
    duration: number; // seconds
    geometry: {
      type: 'LineString';
      coordinates: [number, number][]; // [lng, lat]
    };
  }>;
}

export class OsrmRouterProvider implements IRouterProvider {
  public readonly name = 'OSRM';
  private queue: Promise<void> = Promise.resolve();
  private lastRequestAt = 0;

  constructor(
    private readonly baseUrl = OSRM_BASE_URL,
    private readonly minIntervalMs = 1050,
  ) {}

  private scheduleRateLimited<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const elapsed = Date.now() - this.lastRequestAt;
      const waitMs = Math.max(0, this.minIntervalMs - elapsed);
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      this.lastRequestAt = Date.now();
      return task();
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async route(waypoints: LatLng[]): Promise<RouteResult> {
    if (waypoints.length < 2) {
      throw new Error('At least 2 waypoints are required');
    }

    const coordStr = waypoints.map(([lat, lng]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(';');
    const url = `${this.baseUrl}/route/v1/driving/${coordStr}?overview=full&geometries=geojson`;

    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.scheduleRateLimited(async () => {
          const res = await fetchWithTimeout(url, TIMEOUT_MS);
          if (res.status === 429) {
            throw new Error('OSRM rate limit exceeded (HTTP 429)');
          }
          if (!res.ok) {
            throw new Error(`OSRM HTTP ${res.status}`);
          }
          const json = (await res.json()) as OsrmResponse;
          if (json.code !== 'Ok' || !json.routes || json.routes.length === 0) {
            throw new Error(json.message ?? `OSRM returned status "${json.code}"`);
          }
          const r = json.routes[0];
          const coords: LatLng[] = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
          return {
            distanceKm: Number((r.distance / 1000).toFixed(2)),
            durationMinutes: Number((r.duration / 60).toFixed(1)),
            coords,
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
      throw new Error('OSRM routing request timed out after 10s');
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }
}
