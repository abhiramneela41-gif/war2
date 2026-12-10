import { findIntersectingHazards, isPointInsideHazard } from '../../../shared/geometry.js';
import type { Camp, DispatchPlan, Hazard, ReliefRequest, Supplier } from '../../../shared/schemas.js';
import type { AgentEventBus } from '../events/eventBus.js';

export interface MonitorAssessment {
  planId: string;
  atRisk: boolean;
  riskReason: string | null;
  safetyPassed: boolean;
  changed: boolean;
}

const MONITORED_PLAN_STATUSES = new Set(['proposed', 'approved', 'en_route']);

export class MonitorAgent {
  constructor(private readonly eventBus: AgentEventBus) {}

  evaluatePlansAgainstHazards(
    plans: DispatchPlan[],
    hazards: Hazard[],
    camps: Camp[],
    suppliers: Supplier[],
    requests: ReliefRequest[] = [],
  ): MonitorAssessment[] {
    const activeHazards = hazards.filter((h) => h.active);
    const campById = new Map(camps.map((c) => [c.id, c]));
    const supplierById = new Map(suppliers.map((s) => [s.id, s]));
    const requestById = new Map(requests.map((r) => [r.id, r]));

    const assessments: MonitorAssessment[] = [];

    for (const plan of plans) {
      if (!MONITORED_PLAN_STATUSES.has(plan.status)) continue;

      const reasons: string[] = [];

      const routeHits = findIntersectingHazards(plan.routeCoords, activeHazards);
      if (routeHits.length > 0) {
        reasons.push(
          `Route crosses active hazard(s): ${routeHits.map((h) => h.name).join(', ')}`,
        );
      }

      const req = requestById.get(plan.requestId);
      const camp = req ? campById.get(req.campId) : undefined;
      if (camp) {
        const campHit = activeHazards.find((h) =>
          isPointInsideHazard([camp.lat, camp.lng], h),
        );
        if (campHit) {
          reasons.push(`Camp "${camp.name}" is inside hazard "${campHit.name}"`);
        }
      }

      const supplier = supplierById.get(plan.supplierId);
      if (supplier) {
        const supHit = activeHazards.find((h) =>
          isPointInsideHazard([supplier.lat, supplier.lng], h),
        );
        if (supHit) {
          reasons.push(`Supplier "${supplier.name}" is inside hazard "${supHit.name}"`);
        }
      }

      const atRisk = reasons.length > 0;
      const riskReason = atRisk ? reasons.join('; ') : null;
      const safetyPassed = !atRisk;
      const changed = plan.atRisk !== atRisk || plan.riskReason !== riskReason;

      assessments.push({
        planId: plan.id,
        atRisk,
        riskReason,
        safetyPassed,
        changed,
      });

      if (changed && atRisk) {
        this.eventBus.emit('log', {
          agent: 'MonitorAgent',
          level: 'warning',
          action: 'route_at_risk',
          message: `Route for plan ${plan.id.slice(0, 8)} (${plan.status}) is now at risk: ${riskReason}. Reroute available.`,
          metadata: { planId: plan.id },
        });
      } else if (changed && !atRisk) {
        this.eventBus.emit('log', {
          agent: 'MonitorAgent',
          level: 'success',
          action: 'route_risk_cleared',
          message: `Hazard risk cleared for plan ${plan.id.slice(0, 8)}.`,
          metadata: { planId: plan.id },
        });
      }
    }

    return assessments;
  }
}
