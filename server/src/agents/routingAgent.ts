import {
  findIntersectingHazards,
  generateDetourWaypoints,
  isPointInsideHazard,
  type LatLng,
} from '../../../shared/geometry.js';
import type { Hazard } from '../../../shared/schemas.js';
import type { IRouterProvider, RouteResult } from '../providers/types.js';
import type { AgentEventBus } from '../events/eventBus.js';

export type SafeRouteResult =
  | {
      status: 'ok';
      distanceKm: number;
      durationMinutes: number;
      coords: LatLng[];
      detours: number;
    }
  | {
      status: 'blocked';
      reason: string;
    };

export class RoutingAgent {
  constructor(
    private readonly router: IRouterProvider,
    private readonly eventBus?: AgentEventBus,
  ) {}

  async findSafeLeg(
    start: LatLng,
    end: LatLng,
    hazards: Hazard[],
  ): Promise<SafeRouteResult> {
    const activeHazards = hazards.filter((h) => h.active);

    const startHazard = activeHazards.find((h) => isPointInsideHazard(start, h));
    if (startHazard) {
      return {
        status: 'blocked',
        reason: `Origin point is inside active hazard "${startHazard.name}"`,
      };
    }

    const endHazard = activeHazards.find((h) => isPointInsideHazard(end, h));
    if (endHazard) {
      return {
        status: 'blocked',
        reason: `Destination point is inside active hazard "${endHazard.name}"`,
      };
    }

    let initialRoute: RouteResult;
    try {
      initialRoute = await this.router.route([start, end]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        status: 'blocked',
        reason: `Routing service error: ${message}`,
      };
    }

    const initialHits = findIntersectingHazards(initialRoute.coords, activeHazards);
    if (initialHits.length === 0) {
      return {
        status: 'ok',
        distanceKm: initialRoute.distanceKm,
        durationMinutes: initialRoute.durationMinutes,
        coords: initialRoute.coords,
        detours: 0,
      };
    }

    // Try detour waypoints on both sides of the intersecting hazard for up to 3 rounds
    let currentTargetHazard = initialHits[0];
    let chainedWaypoints: LatLng[] = [];

    for (let round = 1; round <= 3; round++) {
      const [leftWp, rightWp] = generateDetourWaypoints(
        start,
        end,
        currentTargetHazard,
        round,
      );

      const candidates: RouteResult[] = [];
      let bestBlockedCandidate: { route: RouteResult; hits: Hazard[]; wp: LatLng } | null = null;

      for (const wp of [leftWp, rightWp]) {
        // Skip candidate if waypoint itself lands inside an active hazard
        if (activeHazards.some((h) => isPointInsideHazard(wp, h))) {
          continue;
        }

        // Try direct 1-detour path [start, wp, end] and (if round > 1) chained waypoints
        const attempts: LatLng[][] = [[start, wp, end]];
        if (chainedWaypoints.length > 0) {
          attempts.push([start, ...chainedWaypoints, wp, end]);
        }

        for (const waypoints of attempts) {
          try {
            const candidate = await this.router.route(waypoints);
            const hits = findIntersectingHazards(candidate.coords, activeHazards);
            if (hits.length === 0) {
              candidates.push(candidate);
            } else if (
              !bestBlockedCandidate ||
              hits.length < bestBlockedCandidate.hits.length
            ) {
              bestBlockedCandidate = { route: candidate, hits, wp };
            }
          } catch {
            // Try next candidate
          }
        }
      }

      if (candidates.length > 0) {
        candidates.sort((a, b) => a.durationMinutes - b.durationMinutes);
        const best = candidates[0];
        this.eventBus?.emit('log', {
          agent: 'RoutingAgent',
          level: 'info',
          action: 'detour_found',
          message: `Found safe detour in round ${round} around "${currentTargetHazard.name}" (${best.distanceKm.toFixed(1)} km, ${Math.round(best.durationMinutes)} min).`,
        });
        return {
          status: 'ok',
          distanceKm: best.distanceKm,
          durationMinutes: best.durationMinutes,
          coords: best.coords,
          detours: round,
        };
      }

      if (bestBlockedCandidate && bestBlockedCandidate.hits[0].id !== currentTargetHazard.id) {
        chainedWaypoints = [...chainedWaypoints, bestBlockedCandidate.wp];
        currentTargetHazard = bestBlockedCandidate.hits[0];
      }
    }

    const reason = `Blocked: no safe detour around hazard(s) ${initialHits
      .map((h) => `"${h.name}"`)
      .join(', ')} after 3 rounds`;
    this.eventBus?.emit('log', {
      agent: 'RoutingAgent',
      level: 'warning',
      action: 'route_blocked',
      message: reason,
    });
    return {
      status: 'blocked',
      reason,
    };
  }

  async findSafeMultiStopRoute(
    waypoints: LatLng[],
    hazards: Hazard[],
  ): Promise<SafeRouteResult> {
    if (waypoints.length < 2) {
      return { status: 'blocked', reason: 'At least 2 waypoints are required' };
    }

    let totalDistanceKm = 0;
    let totalDurationMinutes = 0;
    let totalDetours = 0;
    const mergedCoords: LatLng[] = [];

    for (let i = 0; i < waypoints.length - 1; i++) {
      const leg = await this.findSafeLeg(waypoints[i], waypoints[i + 1], hazards);
      if (leg.status === 'blocked') {
        return leg;
      }
      totalDistanceKm += leg.distanceKm;
      totalDurationMinutes += leg.durationMinutes;
      totalDetours += leg.detours;
      if (mergedCoords.length === 0) {
        mergedCoords.push(...leg.coords);
      } else {
        mergedCoords.push(...leg.coords.slice(1));
      }
    }

    return {
      status: 'ok',
      distanceKm: Number(totalDistanceKm.toFixed(2)),
      durationMinutes: Number(totalDurationMinutes.toFixed(1)),
      coords: mergedCoords,
      detours: totalDetours,
    };
  }
}
