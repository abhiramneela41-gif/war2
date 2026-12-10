import { describe, expect, it } from 'vitest';
import {
  createCampSchema,
  createHazardSchema,
  createRequestSchema,
  createSupplierSchema,
  createVehicleSchema,
  formatZodErrors,
} from '../../shared/schemas.js';

describe('Shared Zod validators', () => {
  it('validates supplier payload and rejects negative stock or out-of-range coordinates', () => {
    const valid = createSupplierSchema.safeParse({
      name: 'Central Depot',
      lat: 10.0,
      lng: 76.2,
      water: 100,
      food: 50,
      medicine: 0,
      blankets: 25,
    });
    expect(valid.success).toBe(true);

    const invalid = createSupplierSchema.safeParse({
      name: '   ',
      lat: 95,
      lng: -181,
      water: -5,
      food: 1.5,
    });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      const errs = formatZodErrors(invalid.error);
      expect(errs.name).toBeDefined();
      expect(errs.lat).toBeDefined();
      expect(errs.lng).toBeDefined();
      expect(errs.water).toBeDefined();
      expect(errs.food).toBeDefined();
    }
  });

  it('validates camp, vehicle, hazard radius (0..100], and request quantity > 0', () => {
    expect(
      createCampSchema.safeParse({ name: 'Camp A', lat: 10, lng: 76, population: -1 }).success,
    ).toBe(false);
    expect(
      createVehicleSchema.safeParse({ name: 'Truck 1', lat: 10, lng: 76, capacity: 0 }).success,
    ).toBe(false);
    expect(
      createHazardSchema.safeParse({ name: 'Flood', lat: 10, lng: 76, radiusKm: 0 }).success,
    ).toBe(false);
    expect(
      createHazardSchema.safeParse({ name: 'Flood', lat: 10, lng: 76, radiusKm: 101 }).success,
    ).toBe(false);
    expect(
      createHazardSchema.safeParse({ name: 'Flood', lat: 10, lng: 76, radiusKm: 12.5 }).success,
    ).toBe(true);
    expect(
      createRequestSchema.safeParse({ campId: 'c1', item: 'water', quantity: 0, priority: 'high' })
        .success,
    ).toBe(false);
    expect(
      createRequestSchema.safeParse({ campId: 'c1', item: 'water', quantity: 10, priority: 'critical' })
        .success,
    ).toBe(true);
  });
});
