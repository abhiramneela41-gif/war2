import crypto from 'node:crypto';
import type { Camp, ReliefRequest, Supplier, Vehicle } from '../../shared/schemas.js';

/**
 * Explicit sample scenario (Kochi / Central Kerala flood relief corridor).
 * Loaded ONLY when the operator clicks "Load sample scenario" and tagged isSample: true.
 */
export function buildSampleScenario(): {
  suppliers: Supplier[];
  camps: Camp[];
  vehicles: Vehicle[];
  requests: ReliefRequest[];
} {
  const now = new Date().toISOString();

  const s1Id = `sample-sup-${crypto.randomUUID().slice(0, 6)}`;
  const s2Id = `sample-sup-${crypto.randomUUID().slice(0, 6)}`;
  const s3Id = `sample-sup-${crypto.randomUUID().slice(0, 6)}`;

  const c1Id = `sample-camp-${crypto.randomUUID().slice(0, 6)}`;
  const c2Id = `sample-camp-${crypto.randomUUID().slice(0, 6)}`;
  const c3Id = `sample-camp-${crypto.randomUUID().slice(0, 6)}`;

  const v1Id = `sample-veh-${crypto.randomUUID().slice(0, 6)}`;
  const v2Id = `sample-veh-${crypto.randomUUID().slice(0, 6)}`;
  const v3Id = `sample-veh-${crypto.randomUUID().slice(0, 6)}`;

  const suppliers: Supplier[] = [
    {
      id: s1Id,
      name: '[SAMPLE] Ernakulam Port Depot',
      lat: 9.9674,
      lng: 76.2673,
      water: 300,
      food: 220,
      medicine: 120,
      blankets: 180,
      isSample: true,
      createdAt: now,
    },
    {
      id: s2Id,
      name: '[SAMPLE] Aluva Logistics Hub',
      lat: 10.1004,
      lng: 76.357,
      water: 180,
      food: 260,
      medicine: 90,
      blankets: 140,
      isSample: true,
      createdAt: now,
    },
    {
      id: s3Id,
      name: '[SAMPLE] Thrissur Regional Store',
      lat: 10.5276,
      lng: 76.2144,
      water: 240,
      food: 180,
      medicine: 150,
      blankets: 200,
      isSample: true,
      createdAt: now,
    },
  ];

  const camps: Camp[] = [
    {
      id: c1Id,
      name: '[SAMPLE] Perumbavoor Relief Camp',
      lat: 10.1151,
      lng: 76.477,
      population: 480,
      isSample: true,
      createdAt: now,
    },
    {
      id: c2Id,
      name: '[SAMPLE] Chalakudy School Shelter',
      lat: 10.307,
      lng: 76.334,
      population: 340,
      isSample: true,
      createdAt: now,
    },
    {
      id: c3Id,
      name: '[SAMPLE] Kottayam Civic Camp',
      lat: 9.5916,
      lng: 76.5222,
      population: 290,
      isSample: true,
      createdAt: now,
    },
  ];

  const vehicles: Vehicle[] = [
    {
      id: v1Id,
      name: '[SAMPLE] Rescue Truck 01',
      lat: 9.9816,
      lng: 76.2999,
      capacity: 150,
      status: 'idle',
      lastManualUpdateAt: now,
      isSample: true,
      createdAt: now,
    },
    {
      id: v2Id,
      name: '[SAMPLE] High-Axle Van 02',
      lat: 10.15,
      lng: 76.38,
      capacity: 100,
      status: 'idle',
      lastManualUpdateAt: now,
      isSample: true,
      createdAt: now,
    },
    {
      id: v3Id,
      name: '[SAMPLE] Supply Lorry 03',
      lat: 10.48,
      lng: 76.23,
      capacity: 200,
      status: 'idle',
      lastManualUpdateAt: now,
      isSample: true,
      createdAt: now,
    },
  ];

  const requests: ReliefRequest[] = [
    {
      id: `sample-req-${crypto.randomUUID().slice(0, 6)}`,
      campId: c1Id,
      item: 'water',
      quantity: 120,
      fulfilledQty: 0,
      priority: 'critical',
      status: 'pending',
      holdReason: null,
      isSample: true,
      createdAt: new Date(Date.now() - 120_000).toISOString(),
    },
    {
      id: `sample-req-${crypto.randomUUID().slice(0, 6)}`,
      campId: c2Id,
      item: 'medicine',
      quantity: 60,
      fulfilledQty: 0,
      priority: 'high',
      status: 'pending',
      holdReason: null,
      isSample: true,
      createdAt: new Date(Date.now() - 60_000).toISOString(),
    },
    {
      id: `sample-req-${crypto.randomUUID().slice(0, 6)}`,
      campId: c3Id,
      item: 'food',
      quantity: 140,
      fulfilledQty: 0,
      priority: 'normal',
      status: 'pending',
      holdReason: null,
      isSample: true,
      createdAt: now,
    },
  ];

  return { suppliers, camps, vehicles, requests };
}
