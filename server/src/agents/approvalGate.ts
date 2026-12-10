import { findIntersectingHazards, isPointInsideHazard } from '../../../shared/geometry.js';
import type {
  Camp,
  DispatchPlan,
  Hazard,
  ReliefRequest,
  Supplier,
  Vehicle,
} from '../../../shared/schemas.js';
import type { AgentEventBus } from '../events/eventBus.js';

export interface ApprovalValidationInput {
  plan: DispatchPlan;
  request: ReliefRequest | undefined;
  camp: Camp | undefined;
  supplier: Supplier | undefined;
  vehicle: Vehicle | undefined;
  hazards: Hazard[];
  allPlans: DispatchPlan[];
}

export type ApprovalCheckResult =
  | { ok: true }
  | { ok: false; code: 400 | 409; reason: string };

export class ApprovalGate {
  constructor(private readonly eventBus: AgentEventBus) {}

  validateForApproval(
    input: ApprovalValidationInput,
    mode: 'human' | 'autonomous',
  ): ApprovalCheckResult {
    const { plan, request, camp, supplier, vehicle, hazards, allPlans } = input;
    const activeHazards = hazards.filter((h) => h.active);

    if (plan.status !== 'proposed') {
      return {
        ok: false,
        code: 409,
        reason: `Plan cannot be approved because its status is "${plan.status}"`,
      };
    }

    if (!request || request.status === 'delivered') {
      return { ok: false, code: 409, reason: 'Associated relief request is missing or already delivered' };
    }

    if (!camp) {
      return { ok: false, code: 400, reason: 'Destination relief camp no longer exists' };
    }

    const campHazard = activeHazards.find((h) =>
      isPointInsideHazard([camp.lat, camp.lng], h),
    );
    if (campHazard) {
      return {
        ok: false,
        code: 409,
        reason: `Destination camp "${camp.name}" is inside active hazard "${campHazard.name}"`,
      };
    }

    if (!supplier) {
      return { ok: false, code: 400, reason: 'Assigned supplier no longer exists' };
    }

    const supplierHazard = activeHazards.find((h) =>
      isPointInsideHazard([supplier.lat, supplier.lng], h),
    );
    if (supplierHazard) {
      return {
        ok: false,
        code: 409,
        reason: `Supplier "${supplier.name}" is inside active hazard "${supplierHazard.name}"`,
      };
    }

    if (!vehicle) {
      return { ok: false, code: 400, reason: 'Assigned vehicle no longer exists' };
    }

    if (vehicle.status !== 'idle') {
      return {
        ok: false,
        code: 409,
        reason: `Vehicle "${vehicle.name}" is no longer idle (current status: ${vehicle.status})`,
      };
    }

    const conflictingVehiclePlan = allPlans.find(
      (p) =>
        p.id !== plan.id &&
        p.vehicleId === vehicle.id &&
        (p.status === 'approved' || p.status === 'en_route'),
    );
    if (conflictingVehiclePlan) {
      return {
        ok: false,
        code: 409,
        reason: `Vehicle "${vehicle.name}" is already committed to plan ${conflictingVehiclePlan.id.slice(0, 8)}`,
      };
    }

    if (plan.allocatedQty > vehicle.capacity) {
      return {
        ok: false,
        code: 409,
        reason: `Allocated quantity (${plan.allocatedQty}) exceeds vehicle capacity (${vehicle.capacity})`,
      };
    }

    // Re-validate stock against physical stock minus OTHER committed plans
    const otherReserved = allPlans
      .filter(
        (p) =>
          p.id !== plan.id &&
          p.supplierId === supplier.id &&
          p.item === plan.item &&
          (p.status === 'approved' || p.status === 'en_route'),
      )
      .reduce((sum, p) => sum + p.allocatedQty, 0);

    const physicalStock = supplier[plan.item];
    const availableAtApproval = physicalStock - otherReserved;
    if (availableAtApproval < plan.allocatedQty) {
      return {
        ok: false,
        code: 409,
        reason: `Insufficient ${plan.item} stock at "${supplier.name}" (available: ${Math.max(0, availableAtApproval)}, needed: ${plan.allocatedQty})`,
      };
    }

    // Re-validate route vs active hazards
    if (plan.routeCoords.length < 2) {
      return { ok: false, code: 400, reason: 'Plan has no valid route geometry' };
    }
    const routeHits = findIntersectingHazards(plan.routeCoords, activeHazards);
    if (routeHits.length > 0) {
      return {
        ok: false,
        code: 409,
        reason: `Route intersects active hazard(s): ${routeHits.map((h) => h.name).join(', ')}`,
      };
    }

    this.eventBus.emit('log', {
      agent: 'ApprovalGate',
      level: 'success',
      action: mode === 'autonomous' ? 'plan_auto_approved' : 'plan_human_approved',
      message: `${mode === 'autonomous' ? 'Autonomous mode auto-approved' : 'Operator approved'} plan ${plan.id.slice(0, 8)} (${plan.allocatedQty} ${plan.item} via ${vehicle.name}) after safety re-validation.`,
    });

    return { ok: true };
  }
}
