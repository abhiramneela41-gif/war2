import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { haversineKm, type LatLng } from '../../shared/geometry.js';
import { createApp, type AppContext } from '../../server/src/app.js';
import type { IRouterProvider, IWeatherProvider } from '../../server/src/providers/types.js';

function makeRouter(delayMs = 0): IRouterProvider {
  return {
    name: 'TestRouter',
    async route(waypoints: LatLng[]) {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      let distanceKm = 0;
      const coords: LatLng[] = [];
      for (let i = 0; i < waypoints.length - 1; i++) {
        const a = waypoints[i];
        const b = waypoints[i + 1];
        distanceKm += haversineKm(a, b);
        if (i === 0) coords.push(a);
        coords.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], b);
      }
      return {
        distanceKm: Number(distanceKm.toFixed(2)),
        durationMinutes: Number(((distanceKm / 40) * 60).toFixed(1)),
        coords,
      };
    },
  };
}

describe('ReliefSwarm API integration tests', () => {
  const contexts: AppContext[] = [];

  afterEach(() => {
    while (contexts.length > 0) {
      contexts.pop()?.close();
    }
  });

  function setup(options?: { failWeather?: boolean; routerDelayMs?: number }) {
    const weatherProvider: IWeatherProvider = {
      name: 'MockWeather',
      async fetchCurrentWeather(coords) {
        if (options?.failWeather) throw new Error('Open-Meteo unavailable');
        return coords.map((_, i) => ({
          precipitationMm: i === 0 ? 15 : 0.2,
          windSpeedKmh: i === 0 ? 55 : 12,
          windGustsKmh: i === 0 ? 72 : 18,
          temperatureC: 30.5,
          humidityPct: 82,
          weatherCode: i === 0 ? 95 : 1,
          hourlyForecast:
            i === 0
              ? [
                  {
                    timeIso: new Date(Date.now() + 5 * 3600_000).toISOString(),
                    precipitationMm: 15,
                    windSpeedKmh: 55,
                    windGustsKmh: 72,
                    weatherCode: 95,
                  },
                ]
              : [],
          dailyClimate: [
            {
              date: new Date().toISOString().slice(0, 10),
              tempMaxC: 32,
              tempMinC: 24,
              precipitationSumMm: i === 0 ? 55 : 4,
              windGustsMaxKmh: 72,
              weatherCode: i === 0 ? 95 : 1,
            },
          ],
        }));
      },
    };
    const ctx = createApp({
      dbPath: ':memory:',
      routerProvider: makeRouter(options?.routerDelayMs ?? 0),
      weatherProvider,
    });
    contexts.push(ctx);
    return ctx;
  }

  it('validates invalid inputs with 400 and fieldErrors across endpoints', async () => {
    const { app } = setup();

    const badSupplier = await request(app)
      .post('/api/suppliers')
      .send({ name: '', lat: 200, lng: -200, water: -1 });
    expect(badSupplier.status).toBe(400);
    expect(badSupplier.body.fieldErrors.name).toBeDefined();
    expect(badSupplier.body.fieldErrors.lat).toBeDefined();
    expect(badSupplier.body.fieldErrors.lng).toBeDefined();
    expect(badSupplier.body.fieldErrors.water).toBeDefined();

    const badCamp = await request(app)
      .post('/api/camps')
      .send({ name: 'Camp', lat: 10, lng: 76, population: -5 });
    expect(badCamp.status).toBe(400);
    expect(badCamp.body.fieldErrors.population).toBeDefined();

    const badVehicle = await request(app)
      .post('/api/vehicles')
      .send({ name: 'Van', lat: 10, lng: 76, capacity: 0 });
    expect(badVehicle.status).toBe(400);
    expect(badVehicle.body.fieldErrors.capacity).toBeDefined();

    const badHazard = await request(app)
      .post('/api/hazards')
      .send({ name: 'Flood', lat: 10, lng: 76, radiusKm: 150 });
    expect(badHazard.status).toBe(400);
    expect(badHazard.body.fieldErrors.radiusKm).toBeDefined();

    const badReq = await request(app)
      .post('/api/requests')
      .send({ campId: 'missing', item: 'water', quantity: 0, priority: 'high' });
    expect(badReq.status).toBe(400);
    expect(badReq.body.fieldErrors.quantity).toBeDefined();

    const missingCampReq = await request(app)
      .post('/api/requests')
      .send({ campId: 'does-not-exist', item: 'water', quantity: 10, priority: 'high' });
    expect(missingCampReq.status).toBe(400);
    expect(missingCampReq.body.fieldErrors.campId).toBeDefined();
  });

  it('executes full mission lifecycle, blocks deleting active vehicle, and exports JSON', async () => {
    const { app } = setup();

    const supRes = await request(app).post('/api/suppliers').send({
      name: 'Depot A',
      lat: 10.0,
      lng: 76.1,
      water: 100,
      food: 50,
      medicine: 20,
      blankets: 10,
    });
    expect(supRes.status).toBe(201);
    const supId = supRes.body.supplier.id;

    const campRes = await request(app).post('/api/camps').send({
      name: 'Camp A',
      lat: 10.0,
      lng: 76.25,
      population: 120,
    });
    expect(campRes.status).toBe(201);
    const campId = campRes.body.camp.id;

    const vehRes = await request(app).post('/api/vehicles').send({
      name: 'Truck 1',
      lat: 10.0,
      lng: 76.0,
      capacity: 80,
    });
    expect(vehRes.status).toBe(201);
    const vehId = vehRes.body.vehicle.id;

    // Manual vehicle position update
    const posRes = await request(app)
      .patch(`/api/vehicles/${vehId}/position`)
      .send({ lat: 10.01, lng: 76.02 });
    expect(posRes.status).toBe(200);
    expect(posRes.body.vehicle.lat).toBe(10.01);

    const reqRes = await request(app).post('/api/requests').send({
      campId,
      item: 'water',
      quantity: 40,
      priority: 'critical',
    });
    expect(reqRes.status).toBe(201);

    // Plan dispatch
    const planRes = await request(app).post('/api/dispatch/plan').send();
    expect(planRes.status).toBe(200);
    expect(planRes.body.plansCreated).toBe(1);
    const planId = planRes.body.plans[0].id;

    // Cannot delete vehicle while referenced by proposed plan
    const delWhileProposed = await request(app).delete(`/api/vehicles/${vehId}`);
    expect(delWhileProposed.status).toBe(409);

    // Approve -> En Route -> Deliver
    const approveRes = await request(app).post(`/api/plans/${planId}/approve`).send();
    expect(approveRes.status).toBe(200);

    const enRouteRes = await request(app).post(`/api/plans/${planId}/en-route`).send();
    expect(enRouteRes.status).toBe(200);
    expect(enRouteRes.body.plan.status).toBe('en_route');

    const deliverRes = await request(app).post(`/api/plans/${planId}/deliver`).send();
    expect(deliverRes.status).toBe(200);
    expect(deliverRes.body.plan.status).toBe('delivered');
    expect(deliverRes.body.request.status).toBe('delivered');
    expect(deliverRes.body.request.fulfilledQty).toBe(40);
    expect(deliverRes.body.vehicle.status).toBe('idle');
    expect(deliverRes.body.vehicle.lat).toBe(10.0);
    expect(deliverRes.body.vehicle.lng).toBe(76.25);

    // Check supplier stock deducted (100 - 40 = 60)
    const stateRes = await request(app).get('/api/state');
    expect(stateRes.status).toBe(200);
    expect(stateRes.body.suppliers[0].water).toBe(60);

    // Export JSON
    const exportRes = await request(app).get('/api/export');
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers['content-type']).toContain('application/json');
    const exported = JSON.parse(exportRes.text);
    expect(exported.platform).toBe('ReliefSwarm');
    expect(exported.plans).toHaveLength(1);

    // Now vehicle is idle with no active plans, so deletion succeeds
    const delAfter = await request(app).delete(`/api/vehicles/${vehId}`);
    expect(delAfter.status).toBe(200);

    // Update stock works
    const stockRes = await request(app)
      .patch(`/api/suppliers/${supId}/stock`)
      .send({ water: 200, food: 50, medicine: 20, blankets: 10 });
    expect(stockRes.status).toBe(200);
    expect(stockRes.body.supplier.water).toBe(200);
  });

  it('prevents concurrent planning runs and supports hazard monitor + reroute + autonomous mode', async () => {
    const { app } = setup({ routerDelayMs: 60 });

    await request(app).post('/api/sample/load').send();

    // Concurrent planning guard
    const [p1, p2] = await Promise.all([
      request(app).post('/api/dispatch/plan').send(),
      request(app).post('/api/dispatch/plan').send(),
    ]);
    const statuses = [p1.status, p2.status].sort();
    expect(statuses).toEqual([200, 409]);

    const state1 = await request(app).get('/api/state');
    const firstPlan = state1.body.plans[0];
    expect(firstPlan.status).toBe('proposed');

    // Add hazard on the road segment between supplier and camp (not on top of the supplier itself)
    const roadPt = firstPlan.routeCoords[firstPlan.routeCoords.length - 2];
    const hazRes = await request(app).post('/api/hazards').send({
      name: 'Midpoint Flood',
      lat: roadPt[0],
      lng: roadPt[1],
      radiusKm: 3,
      active: true,
    });
    expect(hazRes.status).toBe(201);

    const stateAfterHaz = await request(app).get('/api/state');
    const flaggedPlan = stateAfterHaz.body.plans.find((p: { id: string }) => p.id === firstPlan.id);
    expect(flaggedPlan.atRisk).toBe(true);

    // Reroute clears risk
    const rerouteRes = await request(app).post(`/api/plans/${firstPlan.id}/reroute`).send();
    expect(rerouteRes.status).toBe(200);
    expect(rerouteRes.body.plan.atRisk).toBe(false);
    expect(rerouteRes.body.plan.detours).toBeGreaterThanOrEqual(1);

    // Toggle hazard cleared
    const clearHaz = await request(app)
      .patch(`/api/hazards/${hazRes.body.hazard.id}`)
      .send({ active: false });
    expect(clearHaz.status).toBe(200);
    expect(clearHaz.body.hazard.active).toBe(false);

    // Autonomous mode setting
    const autoRes = await request(app)
      .patch('/api/settings')
      .send({ autonomousMode: true });
    expect(autoRes.status).toBe(200);
    expect(autoRes.body.settings.autonomousMode).toBe(true);
  });

  it('polls weather and handles weather failures gracefully without crashing', async () => {
    const ctx = setup({ failWeather: false });
    await request(ctx.app).post('/api/sample/load').send();

    const okWeather = await request(ctx.app).post('/api/weather/refresh').send();
    expect(okWeather.status).toBe(200);
    expect(okWeather.body.stale).toBe(false);
    expect(okWeather.body.weather.length).toBeGreaterThan(0);
    expect(okWeather.body.weather[0].climateSummary).toContain('30.5°C');
    expect(okWeather.body.alerts.length).toBeGreaterThan(0);

    const firstAlertId = okWeather.body.alerts[0].id;
    const ackRes = await request(ctx.app)
      .post(`/api/alerts/${encodeURIComponent(firstAlertId)}/ack`)
      .send();
    expect(ackRes.status).toBe(200);
    expect(ackRes.body.alert.acknowledged).toBe(true);

    const failCtx = setup({ failWeather: true });
    await request(failCtx.app).post('/api/sample/load').send();
    const failWeather = await request(failCtx.app).post('/api/weather/refresh').send();
    expect(failWeather.status).toBe(200);
    expect(failWeather.body.stale).toBe(true);
    expect(failWeather.body.error).toContain('Open-Meteo unavailable');
  });
});
