export type LatLng = [number, number]; // [lat, lng]

export interface HazardCircle {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusKm: number;
  active: boolean;
}

const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_DEG_LAT = 111.32;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Computes minimum distance in km from a point to a line segment [segStart, segEnd]
 * using a local tangent-plane projection centered at `point`.
 */
export function pointToSegmentDistanceKm(
  point: LatLng,
  segStart: LatLng,
  segEnd: LatLng,
): number {
  const cosLat = Math.max(0.01, Math.cos(toRad(point[0])));
  const kmPerDegLng = KM_PER_DEG_LAT * cosLat;

  const ax = (segStart[1] - point[1]) * kmPerDegLng;
  const ay = (segStart[0] - point[0]) * KM_PER_DEG_LAT;
  const bx = (segEnd[1] - point[1]) * kmPerDegLng;
  const by = (segEnd[0] - point[0]) * KM_PER_DEG_LAT;

  const abx = bx - ax;
  const aby = by - ay;
  const abLenSq = abx * abx + aby * aby;

  if (abLenSq < 1e-12) {
    return Math.hypot(ax, ay);
  }

  const t = Math.max(0, Math.min(1, -(ax * abx + ay * aby) / abLenSq));
  const cx = ax + t * abx;
  const cy = ay + t * aby;
  return Math.hypot(cx, cy);
}

export function isPointInsideHazard(point: LatLng, hazard: Pick<HazardCircle, 'lat' | 'lng' | 'radiusKm'>): boolean {
  return haversineKm(point, [hazard.lat, hazard.lng]) <= hazard.radiusKm;
}

export function segmentIntersectsHazard(
  a: LatLng,
  b: LatLng,
  hazard: Pick<HazardCircle, 'lat' | 'lng' | 'radiusKm'>,
): boolean {
  return pointToSegmentDistanceKm([hazard.lat, hazard.lng], a, b) <= hazard.radiusKm;
}

export function findIntersectingHazards<T extends HazardCircle>(
  routeCoords: LatLng[],
  hazards: T[],
): T[] {
  const activeHazards = hazards.filter((h) => h.active);
  if (activeHazards.length === 0 || routeCoords.length === 0) {
    return [];
  }

  const hits: T[] = [];
  for (const hazard of activeHazards) {
    let intersects = false;
    if (routeCoords.length === 1) {
      intersects = isPointInsideHazard(routeCoords[0], hazard);
    } else {
      for (let i = 0; i < routeCoords.length - 1; i++) {
        if (segmentIntersectsHazard(routeCoords[i], routeCoords[i + 1], hazard)) {
          intersects = true;
          break;
        }
      }
    }
    if (intersects) {
      hits.push(hazard);
    }
  }
  return hits;
}

/**
 * Generates two candidate detour waypoints flanking the hazard circle on opposite sides,
 * perpendicular to the segment [start, end]. `round` is 1-based (1..3).
 */
export function generateDetourWaypoints(
  start: LatLng,
  end: LatLng,
  hazard: Pick<HazardCircle, 'lat' | 'lng' | 'radiusKm'>,
  round: number,
): [LatLng, LatLng] {
  const cosLat = Math.max(0.05, Math.cos(toRad(hazard.lat)));
  const kmPerDegLng = KM_PER_DEG_LAT * cosLat;

  const dx = (end[1] - start[1]) * kmPerDegLng;
  const dy = (end[0] - start[0]) * KM_PER_DEG_LAT;
  const len = Math.hypot(dx, dy);

  // Unit vector perpendicular to start->end
  let nx = 0;
  let ny = 1;
  if (len > 1e-6) {
    nx = -dy / len;
    ny = dx / len;
  }

  const clearanceKm = hazard.radiusKm * (1.35 + (Math.max(1, round) - 1) * 0.65) + 0.5;

  const toLatLng = (xKm: number, yKm: number): LatLng => {
    const lat = Math.max(-89.9, Math.min(89.9, hazard.lat + yKm / KM_PER_DEG_LAT));
    let lng = hazard.lng + xKm / kmPerDegLng;
    if (lng > 180) lng -= 360;
    if (lng < -180) lng += 360;
    return [Number(lat.toFixed(6)), Number(lng.toFixed(6))];
  };

  return [
    toLatLng(nx * clearanceKm, ny * clearanceKm),
    toLatLng(-nx * clearanceKm, -ny * clearanceKm),
  ];
}
