import { describe, expect, it } from 'vitest';
import {
  findIntersectingHazards,
  generateDetourWaypoints,
  haversineKm,
  isPointInsideHazard,
  pointToSegmentDistanceKm,
  segmentIntersectsHazard,
  type LatLng,
} from '../../shared/geometry.js';

describe('Geometry helpers', () => {
  it('computes haversine distance accurately', () => {
    // Kochi to Ernakulam (~3-5 km) or Delhi to Mumbai (~1148 km)
    const delhi: LatLng = [28.6139, 77.209];
    const mumbai: LatLng = [19.076, 72.8777];
    const dist = haversineKm(delhi, mumbai);
    expect(dist).toBeGreaterThan(1130);
    expect(dist).toBeLessThan(1170);
    expect(haversineKm(delhi, delhi)).toBeCloseTo(0, 6);
  });

  it('computes point-to-segment distance for perpendicular and endpoint projections', () => {
    const segStart: LatLng = [10.0, 76.0];
    const segEnd: LatLng = [10.0, 76.2]; // ~21.9 km east

    // Point directly north of midpoint by ~0.05 deg (~5.56 km)
    const midNorth: LatLng = [10.05, 76.1];
    const distMid = pointToSegmentDistanceKm(midNorth, segStart, segEnd);
    expect(distMid).toBeCloseTo(5.566, 1);

    // Point beyond endpoint
    const beyondEnd: LatLng = [10.0, 76.3];
    const distEnd = pointToSegmentDistanceKm(beyondEnd, segStart, segEnd);
    expect(distEnd).toBeCloseTo(haversineKm(beyondEnd, segEnd), 1);

    // Zero-length segment
    expect(pointToSegmentDistanceKm(midNorth, segStart, segStart)).toBeCloseTo(
      haversineKm(midNorth, segStart),
      1,
    );
  });

  it('detects point inside hazard and segment intersection', () => {
    const hazard = { id: 'h1', name: 'Flood Zone', lat: 10.0, lng: 76.1, radiusKm: 5, active: true };
    expect(isPointInsideHazard([10.01, 76.1], hazard)).toBe(true);
    expect(isPointInsideHazard([10.1, 76.1], hazard)).toBe(false);

    // Segment passes directly through hazard center
    expect(segmentIntersectsHazard([10.0, 76.0], [10.0, 76.2], hazard)).toBe(true);
    // Segment far north
    expect(segmentIntersectsHazard([10.2, 76.0], [10.2, 76.2], hazard)).toBe(false);

    const inactiveHazard = { ...hazard, id: 'h2', active: false };
    expect(findIntersectingHazards([[10.0, 76.0], [10.0, 76.2]], [inactiveHazard])).toHaveLength(0);
    expect(findIntersectingHazards([[10.0, 76.0], [10.0, 76.2]], [hazard])).toHaveLength(1);
  });

  it('generates detour waypoints outside the hazard circle on opposite sides', () => {
    const start: LatLng = [10.0, 76.0];
    const end: LatLng = [10.0, 76.2];
    const hazard = { lat: 10.0, lng: 76.1, radiusKm: 5 };

    const [wp1, wp2] = generateDetourWaypoints(start, end, hazard, 1);
    expect(isPointInsideHazard(wp1, hazard)).toBe(false);
    expect(isPointInsideHazard(wp2, hazard)).toBe(false);
    // Opposite sides of latitude 10.0
    expect((wp1[0] - hazard.lat) * (wp2[0] - hazard.lat)).toBeLessThan(0);

    // Round 2 pushes waypoints farther out than round 1
    const [wp1r2] = generateDetourWaypoints(start, end, hazard, 2);
    expect(haversineKm(wp1r2, [hazard.lat, hazard.lng])).toBeGreaterThan(
      haversineKm(wp1, [hazard.lat, hazard.lng]),
    );
  });
});
