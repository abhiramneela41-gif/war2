import { haversineKm, isPointInsideHazard } from '../../../shared/geometry.js';
import type {
  Camp,
  DispatchPlan,
  Hazard,
  ReliefRequest,
  RequestPriority,
  Supplier,
  Vehicle,
} from '../../../shared/schemas.js';
import type { AgentEventBus } from '../events/eventBus.js';
import { computeReservedStockMap, InventoryAgent } from './inventoryAgent.js';
import { RoutingAgent } from './routingAgent.js';

const PRIORITY_RANK: Record<RequestPriority, number> = {
  critical: 0,
  high: 1,
  normal: 2,
};

const ACTIVE_PLAN_STATUSES = new Set(['proposed', 'approved', 'en_route']);

export interface DispatchPlannerInput {
  requests: ReliefRequest[];
  camps: Camp[];
  suppliers: Supplier[];
  vehicles: Vehicle[];
  hazards: Hazard[];
  existingPlans: DispatchPlan[];
  generateId: () => string;
  nowIso?: () => string;
}

export interface DispatchPlannerOutput {
  newPlans: DispatchPlan[];
  updatedRequests: Array<{ id: string; status: ReliefRequest['status']; holdReason: string | null }>;
  clearedBlockedPlanIds: string[];
}

export function sortRequestsByPriority(requests: ReliefRequest[]): ReliefRequest[] {
  return [...requests].sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export class DispatchAgent {
  constructor(
    private readonly inventoryAgent: InventoryAgent,
    private readonly routingAgent: RoutingAgent,
    private readonly eventBus: AgentEventBus,
  ) {}

  async planDispatch(input: DispatchPlannerInput): Promise<DispatchPlannerOutput> {
    const now = input.nowIso ? input.nowIso() : new Date().toISOString();
    const campById = new Map(input.camps.map((c) => [c.id, c]));
    const activeHazards = input.hazards.filter((h) => h.active);

    // Track vehicles already committed to proposed, approved, or en_route plans
    const busyVehicleIds = new Set<string>();
    for (const v of input.vehicles) {
      if (v.status !== 'idle') {
        busyVehicleIds.add(v.id);
      }
    }
    for (const p of input.existingPlans) {
      if (ACTIVE_PLAN_STATUSES.has(p.status)) {
        busyVehicleIds.add(p.vehicleId);
      }
    }

    // Track reserved stock per supplier:item
    const reservedStock = computeReservedStockMap(input.existingPlans);

    // Track already-planned quantities per requestId
    const plannedQtyByRequest = new Map<string, number>();
    for (const p of input.existingPlans) {
      if (ACTIVE_PLAN_STATUSES.has(p.status)) {
        plannedQtyByRequest.set(
          p.requestId,
          (plannedQtyByRequest.get(p.requestId) ?? 0) + p.allocatedQty,
        );
      }
    }

    const sortedRequests = sortRequestsByPriority(
      input.requests.filter((r) => r.status !== 'delivered'),
    );

    const newPlans: DispatchPlan[] = [];
    const updatedRequests: DispatchPlannerOutput['updatedRequests'] = [];
    const clearedBlockedPlanIds: string[] = [];

    for (const req of sortedRequests) {
      const alreadyPlanned = plannedQtyByRequest.get(req.id) ?? 0;
      let remaining = req.quantity - req.fulfilledQty - alreadyPlanned;
      if (remaining <= 0) {
        continue;
      }

      const camp = campById.get(req.campId);
      if (!camp) {
        this.eventBus.emit('log', {
          agent: 'DispatchAgent',
          level: 'error',
          action: 'camp_missing',
          message: `Request ${req.id} references missing camp ${req.campId}.`,
        });
        continue;
      }

      // Camp-in-hazard hold check
      const campHazard = activeHazards.find((h) =>
        isPointInsideHazard([camp.lat, camp.lng], h),
      );
      if (campHazard) {
        const reason = `Camp "${camp.name}" is inside active hazard "${campHazard.name}"`;
        updatedRequests.push({ id: req.id, status: 'held', holdReason: reason });
        this.eventBus.emit('request:held', { requestId: req.id, reason });
        this.eventBus.emit('log', {
          agent: 'DispatchAgent',
          level: 'warning',
          action: 'request_held_hazard',
          message: `Held ${req.priority} request for ${camp.name} (${req.quantity} ${req.item}): ${reason}.`,
        });
        continue;
      }

      // If previously held and hazard is now gone, restore status before planning
      if (req.status === 'held') {
        updatedRequests.push({
          id: req.id,
          status: req.fulfilledQty > 0 ? 'partial' : 'pending',
          holdReason: null,
        });
      }

      // Clear prior blocked markers for this request before re-evaluating
      for (const oldPlan of input.existingPlans) {
        if (oldPlan.requestId === req.id && oldPlan.status === 'blocked') {
          clearedBlockedPlanIds.push(oldPlan.id);
        }
      }

      // Attempt single or multi-supplier (partial fulfilment) planning while remaining > 0
      let iterationGuard = 0;
      while (remaining > 0 && iterationGuard < 10) {
        iterationGuard++;

        const idleVehicles = input.vehicles.filter((v) => !busyVehicleIds.has(v.id));
        if (idleVehicles.length === 0) {
          this.eventBus.emit('log', {
            agent: 'DispatchAgent',
            level: 'warning',
            action: 'no_free_vehicles',
            message: `No idle vehicles left for ${req.priority} request to ${camp.name} (${remaining} ${req.item} remaining).`,
          });
          break;
        }

        const { eligible } = this.inventoryAgent.findAvailableSuppliers(
          req.item,
          input.suppliers,
          input.hazards,
          input.existingPlans,
          reservedStock,
        );

        if (eligible.length === 0) {
          this.eventBus.emit('log', {
            agent: 'DispatchAgent',
            level: 'warning',
            action: 'no_stock',
            message: `No safe supplier has available ${req.item} for ${camp.name} (${remaining} remaining).`,
          });
          break;
        }

        // Build all (vehicle, supplier) pairs and shortlist 3 nearest by heuristic distance
        const pairs = [];
        for (const vehicle of idleVehicles) {
          for (const supOpt of eligible) {
            const heuristicKm =
              haversineKm([vehicle.lat, vehicle.lng], [supOpt.supplier.lat, supOpt.supplier.lng]) +
              haversineKm([supOpt.supplier.lat, supOpt.supplier.lng], [camp.lat, camp.lng]);
            pairs.push({ vehicle, supOpt, heuristicKm });
          }
        }
        pairs.sort((a, b) => a.heuristicKm - b.heuristicKm);
        const shortlisted = pairs.slice(0, 3);

        interface ScoredCandidate {
          vehicle: Vehicle;
          supplier: Supplier;
          allocatedQty: number;
          shortfallQty: number;
          distanceKm: number;
          etaMinutes: number;
          detours: number;
          coords: [number, number][];
        }

        const validCandidates: ScoredCandidate[] = [];
        const blockedReasons: string[] = [];

        for (const candidate of shortlisted) {
          const allocatable = Math.min(
            remaining,
            candidate.supOpt.availableQty,
            candidate.vehicle.capacity,
          );
          if (allocatable <= 0) continue;

          const routeRes = await this.routingAgent.findSafeMultiStopRoute(
            [
              [candidate.vehicle.lat, candidate.vehicle.lng],
              [candidate.supOpt.supplier.lat, candidate.supOpt.supplier.lng],
              [camp.lat, camp.lng],
            ],
            input.hazards,
          );

          if (routeRes.status === 'blocked') {
            blockedReasons.push(
              `${candidate.vehicle.name} -> ${candidate.supOpt.supplier.name}: ${routeRes.reason}`,
            );
            continue;
          }

          validCandidates.push({
            vehicle: candidate.vehicle,
            supplier: candidate.supOpt.supplier,
            allocatedQty: allocatable,
            shortfallQty: remaining - allocatable,
            distanceKm: routeRes.distanceKm,
            etaMinutes: routeRes.durationMinutes,
            detours: routeRes.detours,
            coords: routeRes.coords,
          });
        }

        if (validCandidates.length === 0) {
          const bestPair = shortlisted[0];
          const reason = blockedReasons[0] ?? 'All shortlisted routes blocked by active hazards';
          const blockedPlan: DispatchPlan = {
            id: input.generateId(),
            requestId: req.id,
            vehicleId: bestPair.vehicle.id,
            supplierId: bestPair.supOpt.supplier.id,
            item: req.item,
            allocatedQty: Math.min(remaining, bestPair.supOpt.availableQty, bestPair.vehicle.capacity),
            shortfallQty: remaining,
            distanceKm: 0,
            etaMinutes: 0,
            detours: 0,
            routeCoords: [],
            status: 'blocked',
            atRisk: true,
            riskReason: reason,
            safetyPassed: false,
            createdAt: now,
            updatedAt: now,
          };
          newPlans.push(blockedPlan);
          this.eventBus.emit('log', {
            agent: 'DispatchAgent',
            level: 'error',
            action: 'dispatch_blocked',
            message: `Blocked dispatch for ${camp.name} (${req.item}): ${reason}`,
          });
          break;
        }

        // Score by lowest shortfall first, then lowest ETA
        validCandidates.sort((a, b) => {
          if (a.shortfallQty !== b.shortfallQty) return a.shortfallQty - b.shortfallQty;
          return a.etaMinutes - b.etaMinutes;
        });

        const chosen = validCandidates[0];
        const plan: DispatchPlan = {
          id: input.generateId(),
          requestId: req.id,
          vehicleId: chosen.vehicle.id,
          supplierId: chosen.supplier.id,
          item: req.item,
          allocatedQty: chosen.allocatedQty,
          shortfallQty: chosen.shortfallQty,
          distanceKm: chosen.distanceKm,
          etaMinutes: chosen.etaMinutes,
          detours: chosen.detours,
          routeCoords: chosen.coords,
          status: 'proposed',
          atRisk: false,
          riskReason: null,
          safetyPassed: true,
          createdAt: now,
          updatedAt: now,
        };

        // Reserve stock and mark vehicle busy for subsequent iterations/requests
        const stockKey = `${chosen.supplier.id}:${req.item}`;
        reservedStock.set(stockKey, (reservedStock.get(stockKey) ?? 0) + chosen.allocatedQty);
        busyVehicleIds.add(chosen.vehicle.id);
        plannedQtyByRequest.set(
          req.id,
          (plannedQtyByRequest.get(req.id) ?? 0) + chosen.allocatedQty,
        );
        remaining -= chosen.allocatedQty;

        newPlans.push(plan);
        this.eventBus.emit('plan:proposed', { planId: plan.id, requestId: req.id });
        this.eventBus.emit('log', {
          agent: 'DispatchAgent',
          level: 'success',
          action: 'plan_proposed',
          message: `Proposed ${chosen.vehicle.name} -> ${chosen.supplier.name} -> ${camp.name}: ${chosen.allocatedQty} ${req.item} (${chosen.distanceKm.toFixed(1)} km, ~${Math.round(chosen.etaMinutes)} min, ${chosen.detours} detour(s), shortfall ${chosen.shortfallQty}).`,
        });
      }
    }

    return { newPlans, updatedRequests, clearedBlockedPlanIds };
  }
}
