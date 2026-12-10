import { describe, expect, it } from 'vitest';
import { haversineKm, type LatLng } from '../../shared/geometry.js';
import type {
  Camp,
  DispatchPlan,
  Hazard,
  ReliefRequest,
  Supplier,
  Vehicle,
} from '../../shared/schemas.js';
import { AgentEventBus } from '../../server/src/events/eventBus.js';
import {
  analyzeClimateAndEarlyWarnings,
  classifyWeatherRisk,
  WeatherAgent,
} from '../../server/src/agents/weatherAgent.js';
import { InventoryAgent } from '../../server/src/agents/inventoryAgent.js';
import { RoutingAgent } from '../../server/src/agents/routingAgent.js';
import { DispatchAgent } from '../../server/src/agents/dispatchAgent.js';
import { MonitorAgent } from '../../server/src/agents/monitorAgent.js';
import { ApprovalGate } from '../../server/src/agents/approvalGate.js';
import type { IRouterProvider, IWeatherProvider, RouteResult } from '../../server/src/providers/types.js';

function createMockRouter(blockedFn?: (waypoints: LatLng[]) => boolean): IRouterProvider {
  return {
    name: 'MockRouter',
    async route(waypoints: LatLng[]): Promise<RouteResult> {
      if (blockedFn && blockedFn(waypoints)) {
        throw new Error('No road');
      }
      let distanceKm = 0;
      const coords: LatLng[] = [];
      for (let i = 0; i < waypoints.length - 1; i++) {
        const a = waypoints[i];
        const b = waypoints[i + 1];
        const segDist = haversineKm(a, b);
        distanceKm += segDist;
        const mid: LatLng = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (i === 0) coords.push(a);
        coords.push(mid, b);
      }
      return {
        distanceKm: Number(distanceKm.toFixed(2)),
        durationMinutes: Number(((distanceKm / 40) * 60).toFixed(1)),
        coords,
      };
    },
  };
}

describe('WeatherAgent & risk classification', () => {
  it('classifies low, elevated, and high weather risks accurately', () => {
    expect(classifyWeatherRisk(0, 10, 1).riskLevel).toBe('low');
    expect(classifyWeatherRisk(3.5, 20, 61).riskLevel).toBe('elevated');
    expect(classifyWeatherRisk(0.5, 40, 2).riskLevel).toBe('elevated');
    expect(classifyWeatherRisk(12, 15, 65).riskLevel).toBe('high');
    expect(classifyWeatherRisk(0, 65, 3).riskLevel).toBe('high');
    expect(classifyWeatherRisk(0, 10, 95).riskLevel).toBe('high');
    expect(classifyWeatherRisk(null, null, null).riskLevel).toBe('unknown');
  });

  it('keeps last known good weather marked stale when provider fails', async () => {
    const bus = new AgentEventBus();
    let shouldFail = false;
    const provider: IWeatherProvider = {
      name: 'MockWeather',
      async fetchCurrentWeather(coords) {
        if (shouldFail) throw new Error('Network timeout');
        return coords.map(() => ({ precipitationMm: 14, windSpeedKmh: 25, weatherCode: 95 }));
      },
    };

    const agent = new WeatherAgent(provider, bus);
    const targets = [
      {
        locationKey: 'camp:c1',
        entityType: 'camp' as const,
        entityId: 'c1',
        entityName: 'Camp Alpha',
        lat: 10.0,
        lng: 76.2,
      },
    ];

    const first = await agent.pollLocations(targets, new Map());
    expect(first.stale).toBe(false);
    expect(first.readings[0].riskLevel).toBe('high');
    const prevMap = new Map(first.readings.map((r) => [r.locationKey, r]));

    shouldFail = true;
    const second = await agent.pollLocations(targets, prevMap);
    expect(second.stale).toBe(true);
    expect(second.readings[0].riskLevel).toBe('high');
    expect(second.readings[0].stale).toBe(true);
    expect(second.readings[0].fetchedAt).toBe(first.readings[0].fetchedAt);
    expect(second.readings[0].errorMessage).toContain('Network timeout');
  });

  it('detects pre-disaster flood, thunderstorm, wind, and heat alerts from 72h forecast & 7d climate', () => {
    const nowMs = Date.parse('2026-12-10T10:00:00Z');
    const target = {
      locationKey: 'camp:c1',
      entityType: 'camp' as const,
      entityId: 'c1',
      entityName: 'Camp Alpha',
      lat: 10.1,
      lng: 76.4,
    };

    const result = analyzeClimateAndEarlyWarnings(
      target,
      {
        precipitationMm: 0.2,
        windSpeedKmh: 14,
        windGustsKmh: 22,
        temperatureC: 31.2,
        humidityPct: 80,
        weatherCode: 2,
        hourlyForecast: [
          {
            timeIso: '2026-12-10T20:00:00Z', // +10h -> critical lead time
            precipitationMm: 18.5,
            windSpeedKmh: 55,
            windGustsKmh: 78,
            weatherCode: 95,
          },
        ],
        dailyClimate: [
          {
            date: '2026-12-11',
            tempMaxC: 41.5,
            tempMinC: 27,
            precipitationSumMm: 62,
            windGustsMaxKmh: 78,
            weatherCode: 95,
          },
        ],
      },
      nowMs,
    );

    expect(result.weeklyRainSumMm).toBe(62);
    expect(result.weeklyTempMaxC).toBe(41.5);
    expect(result.alerts.map((a) => a.hazardType).sort()).toEqual([
      'cyclone_wind',
      'extreme_heat',
      'flood_deluge',
      'thunderstorm',
    ]);
    const flood = result.alerts.find((a) => a.hazardType === 'flood_deluge')!;
    expect(flood.leadTimeHours).toBe(10);
    expect(flood.severity).toBe('critical');
  });
});

describe('RoutingAgent safe-route search', () => {
  it('finds a detour around an active hazard circle', async () => {
    const bus = new AgentEventBus();
    const router = createMockRouter();
    const routingAgent = new RoutingAgent(router, bus);

    const hazards: Hazard[] = [
      {
        id: 'h1',
        name: 'Bridge Washout',
        lat: 10.0,
        lng: 76.1,
        radiusKm: 4,
        active: true,
        source: 'manual',
        isSample: false,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];

    const res = await routingAgent.findSafeLeg([10.0, 76.0], [10.0, 76.2], hazards);
    expect(res.status).toBe('ok');
    if (res.status === 'ok') {
      expect(res.detours).toBeGreaterThanOrEqual(1);
      expect(res.coords.length).toBeGreaterThan(3);
    }
  });

  it('returns blocked when destination is inside a hazard or no detour clears hazards', async () => {
    const bus = new AgentEventBus();
    const router = createMockRouter();
    const routingAgent = new RoutingAgent(router, bus);

    // Huge hazard enveloping midpoint AND detours up to 3 rounds when router always passes through hazard
    const giantHazard: Hazard[] = [
      {
        id: 'h_giant',
        name: 'Massive Flood',
        lat: 10.0,
        lng: 76.1,
        radiusKm: 90,
        active: true,
        source: 'manual',
        isSample: false,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];

    const res = await routingAgent.findSafeLeg([10.0, 76.0], [10.0, 76.2], giantHazard);
    expect(res.status).toBe('blocked');
  });
});

describe('DispatchAgent, InventoryAgent, MonitorAgent, and ApprovalGate', () => {
  const baseSuppliers: Supplier[] = [
    {
      id: 's1',
      name: 'North Depot',
      lat: 10.1,
      lng: 76.1,
      water: 30,
      food: 50,
      medicine: 20,
      blankets: 10,
      isSample: false,
      createdAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 's2',
      name: 'South Depot',
      lat: 9.9,
      lng: 76.1,
      water: 40,
      food: 50,
      medicine: 20,
      blankets: 10,
      isSample: false,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];

  const baseCamps: Camp[] = [
    {
      id: 'c1',
      name: 'Camp One',
      lat: 10.0,
      lng: 76.2,
      population: 200,
      isSample: false,
      createdAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 'c2',
      name: 'Camp Two',
      lat: 10.05,
      lng: 76.25,
      population: 150,
      isSample: false,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];

  const baseVehicles: Vehicle[] = [
    {
      id: 'v1',
      name: 'Truck Alpha',
      lat: 10.08,
      lng: 76.08,
      capacity: 35,
      status: 'idle',
      lastManualUpdateAt: null,
      isSample: false,
      createdAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 'v2',
      name: 'Truck Beta',
      lat: 9.92,
      lng: 76.08,
      capacity: 40,
      status: 'idle',
      lastManualUpdateAt: null,
      isSample: false,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];

  it('orders dispatch by priority (critical > high > normal, oldest first) and assigns at most one plan per vehicle', async () => {
    const bus = new AgentEventBus();
    const dispatch = new DispatchAgent(
      new InventoryAgent(bus),
      new RoutingAgent(createMockRouter(), bus),
      bus,
    );

    const requests: ReliefRequest[] = [
      {
        id: 'r_norm',
        campId: 'c1',
        item: 'food',
        quantity: 20,
        fulfilledQty: 0,
        priority: 'normal',
        status: 'pending',
        holdReason: null,
        isSample: false,
        createdAt: '2026-01-01T00:01:00Z',
      },
      {
        id: 'r_crit',
        campId: 'c2',
        item: 'food',
        quantity: 20,
        fulfilledQty: 0,
        priority: 'critical',
        status: 'pending',
        holdReason: null,
        isSample: false,
        createdAt: '2026-01-01T00:02:00Z',
      },
      {
        id: 'r_high',
        campId: 'c1',
        item: 'food',
        quantity: 20,
        fulfilledQty: 0,
        priority: 'high',
        status: 'pending',
        holdReason: null,
        isSample: false,
        createdAt: '2026-01-01T00:03:00Z',
      },
    ];

    let seq = 1;
    const out = await dispatch.planDispatch({
      requests,
      camps: baseCamps,
      suppliers: baseSuppliers,
      vehicles: baseVehicles, // only 2 vehicles!
      hazards: [],
      existingPlans: [],
      generateId: () => `p_${seq++}`,
    });

    // Only 2 idle vehicles -> critical and high get planned, normal waits
    expect(out.newPlans).toHaveLength(2);
    expect(out.newPlans[0].requestId).toBe('r_crit');
    expect(out.newPlans[1].requestId).toBe('r_high');
    // Distinct vehicles assigned
    expect(new Set(out.newPlans.map((p) => p.vehicleId)).size).toBe(2);
  });

  it('reserves stock across plans so stock is never over-allocated and supports partial fulfilment across suppliers', async () => {
    const bus = new AgentEventBus();
    const dispatch = new DispatchAgent(
      new InventoryAgent(bus),
      new RoutingAgent(createMockRouter(), bus),
      bus,
    );

    // Request 55 units of water: s1 has 30, s2 has 40; v1 cap 35, v2 cap 40 -> splits across suppliers
    const requests: ReliefRequest[] = [
      {
        id: 'r1',
        campId: 'c1',
        item: 'water',
        quantity: 55,
        fulfilledQty: 0,
        priority: 'critical',
        status: 'pending',
        holdReason: null,
        isSample: false,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];

    let seq = 1;
    const out = await dispatch.planDispatch({
      requests,
      camps: baseCamps,
      suppliers: baseSuppliers,
      vehicles: baseVehicles,
      hazards: [],
      existingPlans: [],
      generateId: () => `p_${seq++}`,
    });

    expect(out.newPlans.length).toBe(2);
    const totalAllocated = out.newPlans.reduce((sum, p) => sum + p.allocatedQty, 0);
    expect(totalAllocated).toBe(55);
    for (const p of out.newPlans) {
      const sup = baseSuppliers.find((s) => s.id === p.supplierId)!;
      expect(p.allocatedQty).toBeLessThanOrEqual(sup.water);
    }

    // Running planner again with existing plans reserves the 55 water and leaves only 15 water
    const inv = new InventoryAgent(bus).findAvailableSuppliers(
      'water',
      baseSuppliers,
      [],
      out.newPlans,
    );
    const totalRemainingWater = inv.eligible.reduce((s, e) => s + e.availableQty, 0);
    expect(totalRemainingWater).toBe(15);
  });

  it('holds requests when destination camp is inside an active hazard', async () => {
    const bus = new AgentEventBus();
    const dispatch = new DispatchAgent(
      new InventoryAgent(bus),
      new RoutingAgent(createMockRouter(), bus),
      bus,
    );

    const hazardAtCamp: Hazard[] = [
      {
        id: 'h_camp',
        name: 'Camp Flooding',
        lat: baseCamps[0].lat,
        lng: baseCamps[0].lng,
        radiusKm: 3,
        active: true,
        source: 'manual',
        isSample: false,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];

    const requests: ReliefRequest[] = [
      {
        id: 'r_held',
        campId: 'c1',
        item: 'medicine',
        quantity: 10,
        fulfilledQty: 0,
        priority: 'critical',
        status: 'pending',
        holdReason: null,
        isSample: false,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];

    let seq = 1;
    const out = await dispatch.planDispatch({
      requests,
      camps: baseCamps,
      suppliers: baseSuppliers,
      vehicles: baseVehicles,
      hazards: hazardAtCamp,
      existingPlans: [],
      generateId: () => `p_${seq++}`,
    });

    expect(out.newPlans).toHaveLength(0);
    expect(out.updatedRequests).toHaveLength(1);
    expect(out.updatedRequests[0].status).toBe('held');
    expect(out.updatedRequests[0].holdReason).toContain('Camp Flooding');
  });

  it('MonitorAgent flags active routes crossing new hazards and ApprovalGate blocks unsafe approvals', () => {
    const bus = new AgentEventBus();
    const monitor = new MonitorAgent(bus);
    const gate = new ApprovalGate(bus);

    const plan: DispatchPlan = {
      id: 'p1',
      requestId: 'r1',
      vehicleId: 'v1',
      supplierId: 's1',
      item: 'water',
      allocatedQty: 20,
      shortfallQty: 0,
      distanceKm: 15,
      etaMinutes: 22,
      detours: 0,
      routeCoords: [
        [10.08, 76.08],
        [10.04, 76.14],
        [10.0, 76.2],
      ],
      status: 'proposed',
      atRisk: false,
      riskReason: null,
      safetyPassed: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    const newHazard: Hazard = {
      id: 'h_mid',
      name: 'Landslide',
      lat: 10.04,
      lng: 76.14,
      radiusKm: 2,
      active: true,
      source: 'manual',
      isSample: false,
      createdAt: '2026-01-01T00:00:00Z',
    };

    const assessments = monitor.evaluatePlansAgainstHazards(
      [plan],
      [newHazard],
      baseCamps,
      baseSuppliers,
      [
        {
          id: 'r1',
          campId: 'c1',
          item: 'water',
          quantity: 20,
          fulfilledQty: 0,
          priority: 'high',
          status: 'pending',
          holdReason: null,
          isSample: false,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    );

    expect(assessments).toHaveLength(1);
    expect(assessments[0].atRisk).toBe(true);
    expect(assessments[0].riskReason).toContain('Landslide');

    const approval = gate.validateForApproval(
      {
        plan,
        request: {
          id: 'r1',
          campId: 'c1',
          item: 'water',
          quantity: 20,
          fulfilledQty: 0,
          priority: 'high',
          status: 'pending',
          holdReason: null,
          isSample: false,
          createdAt: '2026-01-01T00:00:00Z',
        },
        camp: baseCamps[0],
        supplier: baseSuppliers[0],
        vehicle: baseVehicles[0],
        hazards: [newHazard],
        allPlans: [plan],
      },
      'human',
    );
    expect(approval.ok).toBe(false);
    if (!approval.ok) {
      expect(approval.reason).toContain('Landslide');
    }
  });
});
