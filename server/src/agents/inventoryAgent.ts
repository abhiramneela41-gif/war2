import { isPointInsideHazard } from '../../../shared/geometry.js';
import type { DispatchPlan, Hazard, Supplier, SupplyItem } from '../../../shared/schemas.js';
import type { AgentEventBus } from '../events/eventBus.js';

export interface AvailableSupplierOption {
  supplier: Supplier;
  physicalQty: number;
  reservedQty: number;
  availableQty: number;
}

export interface InventorySearchResult {
  eligible: AvailableSupplierOption[];
  excludedByHazard: Array<{ supplier: Supplier; hazardName: string }>;
}

const RESERVING_STATUSES = new Set(['proposed', 'approved', 'en_route']);

export function computeReservedStockMap(plans: DispatchPlan[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const plan of plans) {
    if (!RESERVING_STATUSES.has(plan.status)) continue;
    const key = `${plan.supplierId}:${plan.item}`;
    map.set(key, (map.get(key) ?? 0) + plan.allocatedQty);
  }
  return map;
}

export class InventoryAgent {
  constructor(private readonly eventBus?: AgentEventBus) {}

  findAvailableSuppliers(
    item: SupplyItem,
    suppliers: Supplier[],
    hazards: Hazard[],
    activePlans: DispatchPlan[],
    reservedOverrides?: Map<string, number>,
  ): InventorySearchResult {
    const reservedMap = reservedOverrides ?? computeReservedStockMap(activePlans);
    const activeHazards = hazards.filter((h) => h.active);

    const eligible: AvailableSupplierOption[] = [];
    const excludedByHazard: Array<{ supplier: Supplier; hazardName: string }> = [];

    for (const supplier of suppliers) {
      const hitHazard = activeHazards.find((h) =>
        isPointInsideHazard([supplier.lat, supplier.lng], h),
      );
      if (hitHazard) {
        excludedByHazard.push({ supplier, hazardName: hitHazard.name });
        continue;
      }

      const physicalQty = supplier[item];
      const reservedQty = reservedMap.get(`${supplier.id}:${item}`) ?? 0;
      const availableQty = Math.max(0, physicalQty - reservedQty);

      if (availableQty > 0) {
        eligible.push({
          supplier,
          physicalQty,
          reservedQty,
          availableQty,
        });
      }
    }

    if (excludedByHazard.length > 0 && this.eventBus) {
      this.eventBus.emit('log', {
        agent: 'InventoryAgent',
        level: 'warning',
        action: 'suppliers_excluded_hazard',
        message: `Excluded ${excludedByHazard.length} supplier(s) inside active hazards: ${excludedByHazard
          .map((e) => `${e.supplier.name} (${e.hazardName})`)
          .join(', ')}`,
      });
    }

    return { eligible, excludedByHazard };
  }
}
