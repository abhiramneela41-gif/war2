import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import {
  createCampSchema,
  createHazardSchema,
  createRequestSchema,
  createSupplierSchema,
  createVehicleSchema,
  formatZodErrors,
  settingsUpdateSchema,
  toggleHazardSchema,
  updateSupplierStockSchema,
  updateVehiclePositionSchema,
  type AppState,
} from '../../shared/schemas.js';
import { ReliefDatabase } from './db/database.js';
import { AgentEventBus } from './events/eventBus.js';
import type { IRouterProvider, IWeatherProvider } from './providers/types.js';
import { WeatherAgent, type WeatherTarget } from './agents/weatherAgent.js';
import { InventoryAgent } from './agents/inventoryAgent.js';
import { RoutingAgent } from './agents/routingAgent.js';
import { DispatchAgent } from './agents/dispatchAgent.js';
import { MonitorAgent } from './agents/monitorAgent.js';
import { ApprovalGate } from './agents/approvalGate.js';
import { buildSampleScenario } from './sampleScenario.js';

export interface AppContext {
  app: express.Express;
  db: ReliefDatabase;
  eventBus: AgentEventBus;
  weatherAgent: WeatherAgent;
  startWeatherPolling: (intervalMs?: number) => void;
  stopWeatherPolling: () => void;
  close: () => void;
}

export function createApp(options: {
  dbPath: string;
  routerProvider: IRouterProvider;
  weatherProvider: IWeatherProvider;
}): AppContext {
  const db = new ReliefDatabase(options.dbPath);
  const eventBus = new AgentEventBus();

  const weatherAgent = new WeatherAgent(options.weatherProvider, eventBus);
  const inventoryAgent = new InventoryAgent(eventBus);
  const routingAgent = new RoutingAgent(options.routerProvider, eventBus);
  const dispatchAgent = new DispatchAgent(inventoryAgent, routingAgent, eventBus);
  const monitorAgent = new MonitorAgent(eventBus);
  const approvalGate = new ApprovalGate(eventBus);

  let planningInProgress = false;
  let weatherPollingTimer: NodeJS.Timeout | null = null;
  const sseClients = new Set<Response>();

  const broadcastSse = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const broadcastState = () => {
    broadcastSse('state', db.getFullState(planningInProgress));
  };

  // Persist every agent log emitted on the EventBus and stream it to SSE clients
  eventBus.on('log', (entry) => {
    const saved = db.appendLog(entry);
    broadcastSse('log', saved);
  });

  const runMonitorEvaluation = () => {
    const plans = db.listPlans();
    const hazards = db.listHazards();
    const camps = db.listCamps();
    const suppliers = db.listSuppliers();
    const requests = db.listRequests();

    const assessments = monitorAgent.evaluatePlansAgainstHazards(
      plans,
      hazards,
      camps,
      suppliers,
      requests,
    );

    for (const a of assessments) {
      if (a.changed) {
        db.updatePlan(a.planId, {
          atRisk: a.atRisk,
          riskReason: a.riskReason,
          safetyPassed: a.safetyPassed,
        });
      }
    }
    return assessments;
  };

  eventBus.on('hazard:created', () => {
    runMonitorEvaluation();
  });
  eventBus.on('hazard:updated', () => {
    runMonitorEvaluation();
  });

  const collectWeatherTargets = (): WeatherTarget[] => {
    const targets: WeatherTarget[] = [];
    for (const s of db.listSuppliers()) {
      targets.push({
        locationKey: `supplier:${s.id}`,
        entityType: 'supplier',
        entityId: s.id,
        entityName: s.name,
        lat: s.lat,
        lng: s.lng,
      });
    }
    for (const c of db.listCamps()) {
      targets.push({
        locationKey: `camp:${c.id}`,
        entityType: 'camp',
        entityId: c.id,
        entityName: c.name,
        lat: c.lat,
        lng: c.lng,
      });
    }
    for (const v of db.listVehicles()) {
      targets.push({
        locationKey: `vehicle:${v.id}`,
        entityType: 'vehicle',
        entityId: v.id,
        entityName: v.name,
        lat: v.lat,
        lng: v.lng,
      });
    }
    return targets;
  };

  const refreshWeather = async () => {
    const targets = collectWeatherTargets();
    const prevList = db.listWeatherReadings();
    const prevMap = new Map(prevList.map((r) => [r.locationKey, r]));
    const prevAlertsMap = new Map(db.listEarlyWarnings().map((a) => [a.id, a]));
    const result = await weatherAgent.pollLocations(targets, prevMap, prevAlertsMap);
    db.replaceWeatherReadings(result.readings);
    db.replaceEarlyWarnings(result.alerts);
    broadcastState();
    return result;
  };

  const approvePlanInternal = (
    planId: string,
    mode: 'human' | 'autonomous',
  ): { ok: true; state: AppState } | { ok: false; code: 400 | 404 | 409; error: string } => {
    const plan = db.getPlan(planId);
    if (!plan) {
      return { ok: false, code: 404, error: 'Dispatch plan not found' };
    }
    const request = db.getRequest(plan.requestId);
    const camp = request ? db.getCamp(request.campId) : undefined;
    const supplier = db.getSupplier(plan.supplierId);
    const vehicle = db.getVehicle(plan.vehicleId);
    const hazards = db.listHazards();
    const allPlans = db.listPlans();

    const check = approvalGate.validateForApproval(
      { plan, request, camp, supplier, vehicle, hazards, allPlans },
      mode,
    );

    if (!check.ok) {
      db.updatePlan(plan.id, {
        safetyPassed: false,
        atRisk: true,
        riskReason: check.reason,
      });
      eventBus.emit('log', {
        agent: 'ApprovalGate',
        level: 'error',
        action: 'approval_rejected',
        message: `Approval blocked for plan ${plan.id.slice(0, 8)}: ${check.reason}`,
      });
      broadcastState();
      return { ok: false, code: check.code, error: check.reason };
    }

    const tx = db.db.transaction(() => {
      db.updatePlan(plan.id, {
        status: 'approved',
        safetyPassed: true,
        atRisk: false,
        riskReason: null,
      });
      db.updateVehicleStatus(plan.vehicleId, 'assigned');
      if (request && (request.status === 'pending' || request.status === 'held')) {
        db.updateRequestProgress(request.id, { status: 'planned', holdReason: null });
      }
    });
    tx();
    broadcastState();
    return { ok: true, state: db.getFullState(planningInProgress) };
  };

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const paramId = (req: Request): string => {
    const raw = req.params.id;
    return Array.isArray(raw) ? raw[0] : raw;
  };

  const sendValidationError = (res: Response, parsedError: Parameters<typeof formatZodErrors>[0]) => {
    res.status(400).json({
      error: 'Validation failed',
      fieldErrors: formatZodErrors(parsedError),
    });
  };

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'ReliefSwarm' });
  });

  app.get('/api/state', (_req: Request, res: Response) => {
    res.json(db.getFullState(planningInProgress));
  });

  app.get('/api/events', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const initialPayload = `event: state\ndata: ${JSON.stringify(db.getFullState(planningInProgress))}\n\n`;
    if (process.env.VERCEL === '1') {
      res.write(`retry: 10000\n${initialPayload}`);
      res.end();
      return;
    }

    sseClients.add(res);
    res.write(initialPayload);

    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  app.get('/api/export', (_req: Request, res: Response) => {
    const state = db.getFullState(planningInProgress);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="reliefswarm-state.json"');
    res.send(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          platform: 'ReliefSwarm',
          ...state,
        },
        null,
        2,
      ),
    );
  });

  // --- Suppliers ---
  app.post('/api/suppliers', (req: Request, res: Response) => {
    const parsed = createSupplierSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const supplier = {
      id: `sup-${crypto.randomUUID().slice(0, 8)}`,
      ...parsed.data,
      isSample: false,
      createdAt: new Date().toISOString(),
    };
    db.insertSupplier(supplier);
    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'supplier_added',
      message: `Added supplier "${supplier.name}" at (${supplier.lat.toFixed(4)}, ${supplier.lng.toFixed(4)}).`,
    });
    broadcastState();
    return res.status(201).json({ supplier });
  });

  app.patch('/api/suppliers/:id/stock', (req: Request, res: Response) => {
    const supplier = db.getSupplier(paramId(req));
    if (!supplier) return res.status(404).json({ error: 'Supplier not found' });

    const parsed = updateSupplierStockSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    db.updateSupplierStock(supplier.id, parsed.data);
    const updated = db.getSupplier(supplier.id);
    eventBus.emit('log', {
      agent: 'InventoryAgent',
      level: 'info',
      action: 'stock_updated',
      message: `Updated stock for "${supplier.name}": W=${parsed.data.water}, F=${parsed.data.food}, M=${parsed.data.medicine}, B=${parsed.data.blankets}.`,
    });
    broadcastState();
    return res.json({ supplier: updated });
  });

  app.delete('/api/suppliers/:id', (req: Request, res: Response) => {
    const supplier = db.getSupplier(paramId(req));
    if (!supplier) return res.status(404).json({ error: 'Supplier not found' });

    const busyPlan = db
      .listPlans()
      .find(
        (p) =>
          p.supplierId === supplier.id &&
          (p.status === 'proposed' || p.status === 'approved' || p.status === 'en_route'),
      );
    if (busyPlan) {
      return res.status(409).json({
        error: `Cannot delete supplier "${supplier.name}" while referenced by active plan ${busyPlan.id.slice(0, 8)}`,
      });
    }

    db.deleteSupplier(supplier.id);
    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'supplier_deleted',
      message: `Deleted supplier "${supplier.name}".`,
    });
    broadcastState();
    return res.json({ deleted: true });
  });

  // --- Camps ---
  app.post('/api/camps', (req: Request, res: Response) => {
    const parsed = createCampSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const camp = {
      id: `camp-${crypto.randomUUID().slice(0, 8)}`,
      ...parsed.data,
      isSample: false,
      createdAt: new Date().toISOString(),
    };
    db.insertCamp(camp);
    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'camp_added',
      message: `Added relief camp "${camp.name}" (population ${camp.population}).`,
    });
    broadcastState();
    return res.status(201).json({ camp });
  });

  app.delete('/api/camps/:id', (req: Request, res: Response) => {
    const camp = db.getCamp(paramId(req));
    if (!camp) return res.status(404).json({ error: 'Camp not found' });

    const activeReq = db
      .listRequests()
      .find((r) => r.campId === camp.id && r.status !== 'delivered');
    if (activeReq) {
      return res.status(409).json({
        error: `Cannot delete camp "${camp.name}" while it has open relief requests`,
      });
    }

    db.deleteCamp(camp.id);
    broadcastState();
    return res.json({ deleted: true });
  });

  // --- Vehicles ---
  app.post('/api/vehicles', (req: Request, res: Response) => {
    const parsed = createVehicleSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const vehicle = {
      id: `veh-${crypto.randomUUID().slice(0, 8)}`,
      ...parsed.data,
      status: 'idle' as const,
      lastManualUpdateAt: new Date().toISOString(),
      isSample: false,
      createdAt: new Date().toISOString(),
    };
    db.insertVehicle(vehicle);
    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'vehicle_added',
      message: `Added vehicle "${vehicle.name}" (capacity ${vehicle.capacity}).`,
    });
    broadcastState();
    return res.status(201).json({ vehicle });
  });

  app.patch('/api/vehicles/:id/position', (req: Request, res: Response) => {
    const vehicle = db.getVehicle(paramId(req));
    if (!vehicle) return res.status(404).json({ error: 'Vehicle not found' });

    const parsed = updateVehiclePositionSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const updatedAt = new Date().toISOString();
    db.updateVehiclePosition(vehicle.id, parsed.data.lat, parsed.data.lng, updatedAt);
    const updated = db.getVehicle(vehicle.id);
    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'vehicle_manual_position',
      message: `Manual position update (no live GPS) for "${vehicle.name}" -> (${parsed.data.lat.toFixed(4)}, ${parsed.data.lng.toFixed(4)}).`,
    });
    broadcastState();
    return res.json({ vehicle: updated });
  });

  app.delete('/api/vehicles/:id', (req: Request, res: Response) => {
    const vehicle = db.getVehicle(paramId(req));
    if (!vehicle) return res.status(404).json({ error: 'Vehicle not found' });

    if (vehicle.status !== 'idle') {
      return res.status(409).json({
        error: `Cannot delete vehicle "${vehicle.name}" while on an active mission (status: ${vehicle.status})`,
      });
    }

    const activePlan = db
      .listPlans()
      .find(
        (p) =>
          p.vehicleId === vehicle.id &&
          (p.status === 'proposed' || p.status === 'approved' || p.status === 'en_route'),
      );
    if (activePlan) {
      return res.status(409).json({
        error: `Cannot delete vehicle "${vehicle.name}" while assigned to active plan ${activePlan.id.slice(0, 8)}`,
      });
    }

    db.deleteVehicle(vehicle.id);
    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'vehicle_deleted',
      message: `Deleted vehicle "${vehicle.name}".`,
    });
    broadcastState();
    return res.json({ deleted: true });
  });

  // --- Hazards ---
  app.post('/api/hazards', (req: Request, res: Response) => {
    const parsed = createHazardSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const hazard = {
      id: `haz-${crypto.randomUUID().slice(0, 8)}`,
      ...parsed.data,
      isSample: false,
      createdAt: new Date().toISOString(),
    };
    db.insertHazard(hazard);
    eventBus.emit('log', {
      agent: 'System',
      level: 'warning',
      action: 'hazard_added',
      message: `Hazard zone "${hazard.name}" added (${hazard.radiusKm} km radius, source: ${hazard.source}).`,
    });
    eventBus.emit('hazard:created', { hazardId: hazard.id });
    broadcastState();
    return res.status(201).json({ hazard });
  });

  app.patch('/api/hazards/:id', (req: Request, res: Response) => {
    const hazard = db.getHazard(paramId(req));
    if (!hazard) return res.status(404).json({ error: 'Hazard not found' });

    const parsed = toggleHazardSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    db.setHazardActive(hazard.id, parsed.data.active);
    const updated = db.getHazard(hazard.id);
    eventBus.emit('log', {
      agent: 'System',
      level: parsed.data.active ? 'warning' : 'success',
      action: parsed.data.active ? 'hazard_reactivated' : 'hazard_cleared',
      message: `Hazard "${hazard.name}" ${parsed.data.active ? 'reactivated' : 'marked cleared'}.`,
    });
    eventBus.emit('hazard:updated', { hazardId: hazard.id, active: parsed.data.active });
    broadcastState();
    return res.json({ hazard: updated });
  });

  app.delete('/api/hazards/:id', (req: Request, res: Response) => {
    const hazard = db.getHazard(paramId(req));
    if (!hazard) return res.status(404).json({ error: 'Hazard not found' });

    db.deleteHazard(hazard.id);
    runMonitorEvaluation();
    broadcastState();
    return res.json({ deleted: true });
  });

  // --- Requests ---
  app.post('/api/requests', (req: Request, res: Response) => {
    const parsed = createRequestSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const camp = db.getCamp(parsed.data.campId);
    if (!camp) {
      return res.status(400).json({
        error: 'Validation failed',
        fieldErrors: { campId: 'Selected relief camp does not exist' },
      });
    }

    const request = {
      id: `req-${crypto.randomUUID().slice(0, 8)}`,
      campId: parsed.data.campId,
      item: parsed.data.item,
      quantity: parsed.data.quantity,
      fulfilledQty: 0,
      priority: parsed.data.priority,
      status: 'pending' as const,
      holdReason: null,
      isSample: false,
      createdAt: new Date().toISOString(),
    };
    db.insertRequest(request);
    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'request_created',
      message: `New ${request.priority.toUpperCase()} request at "${camp.name}": ${request.quantity} ${request.item}.`,
    });
    broadcastState();
    return res.status(201).json({ request });
  });

  // --- Weather & Early Warnings ---
  app.post('/api/weather/refresh', async (_req: Request, res: Response) => {
    const result = await refreshWeather();
    return res.json({
      weather: result.readings,
      alerts: result.alerts,
      stale: result.stale,
      error: result.error ?? null,
    });
  });

  app.post('/api/alerts/:id/ack', (req: Request, res: Response) => {
    const id = decodeURIComponent(paramId(req));
    const updated = db.acknowledgeEarlyWarning(id);
    if (!updated) {
      return res.status(404).json({ error: 'Early warning alert not found' });
    }
    eventBus.emit('log', {
      agent: 'WeatherAgent',
      level: 'info',
      action: 'alert_acknowledged',
      message: `Operator acknowledged early warning: ${updated.title}.`,
    });
    broadcastState();
    return res.json({ alert: updated });
  });

  // --- Dispatch Planning ---
  app.post('/api/dispatch/plan', async (_req: Request, res: Response) => {
    if (planningInProgress) {
      return res.status(409).json({ error: 'Dispatch planning is already in progress' });
    }

    planningInProgress = true;
    broadcastState();

    try {
      const output = await dispatchAgent.planDispatch({
        requests: db.listRequests(),
        camps: db.listCamps(),
        suppliers: db.listSuppliers(),
        vehicles: db.listVehicles(),
        hazards: db.listHazards(),
        existingPlans: db.listPlans(),
        generateId: () => `plan-${crypto.randomUUID().slice(0, 8)}`,
      });

      const tx = db.db.transaction(() => {
        for (const oldBlockedId of output.clearedBlockedPlanIds) {
          db.deletePlan(oldBlockedId);
        }
        for (const u of output.updatedRequests) {
          db.updateRequestProgress(u.id, { status: u.status, holdReason: u.holdReason });
        }
        for (const plan of output.newPlans) {
          db.insertPlan(plan);
        }
      });
      tx();

      const settings = db.getSettings();
      if (settings.autonomousMode) {
        for (const plan of output.newPlans) {
          if (plan.status === 'proposed' && plan.safetyPassed && !plan.atRisk) {
            approvePlanInternal(plan.id, 'autonomous');
          }
        }
      }

      broadcastState();
      return res.json({
        plansCreated: output.newPlans.length,
        plans: output.newPlans,
        state: db.getFullState(false),
      });
    } finally {
      planningInProgress = false;
      broadcastState();
    }
  });

  // --- Mission Lifecycle ---
  app.post('/api/plans/:id/approve', (req: Request, res: Response) => {
    const id = paramId(req);
    const result = approvePlanInternal(id, 'human');
    if (!result.ok) {
      return res.status(result.code).json({ error: result.error });
    }
    return res.json({ plan: db.getPlan(id), state: result.state });
  });

  app.post('/api/plans/:id/reject', (req: Request, res: Response) => {
    const plan = db.getPlan(paramId(req));
    if (!plan) return res.status(404).json({ error: 'Dispatch plan not found' });
    if (plan.status !== 'proposed' && plan.status !== 'approved') {
      return res.status(409).json({
        error: `Cannot reject/cancel plan in status "${plan.status}"`,
      });
    }

    const tx = db.db.transaction(() => {
      db.updatePlan(plan.id, { status: 'rejected' });
      if (plan.status === 'approved') {
        db.updateVehicleStatus(plan.vehicleId, 'idle');
      }
      const reqRow = db.getRequest(plan.requestId);
      if (reqRow && reqRow.status === 'planned') {
        db.updateRequestProgress(reqRow.id, {
          status: reqRow.fulfilledQty > 0 ? 'partial' : 'pending',
        });
      }
    });
    tx();

    eventBus.emit('log', {
      agent: 'ApprovalGate',
      level: 'info',
      action: 'plan_rejected',
      message: `Operator rejected/cancelled plan ${plan.id.slice(0, 8)}. Stock reservation and vehicle released.`,
    });
    broadcastState();
    return res.json({ plan: db.getPlan(plan.id) });
  });

  app.post('/api/plans/:id/en-route', (req: Request, res: Response) => {
    const plan = db.getPlan(paramId(req));
    if (!plan) return res.status(404).json({ error: 'Dispatch plan not found' });
    if (plan.status !== 'approved') {
      return res.status(409).json({
        error: `Plan must be approved before marking en route (current: ${plan.status})`,
      });
    }

    // Re-check hazards before departure
    runMonitorEvaluation();
    const refreshed = db.getPlan(plan.id)!;
    if (refreshed.atRisk) {
      return res.status(409).json({
        error: `Cannot depart while route is at risk (${refreshed.riskReason}). Use Reroute first.`,
      });
    }

    const tx = db.db.transaction(() => {
      db.updatePlan(plan.id, { status: 'en_route' });
      db.updateVehicleStatus(plan.vehicleId, 'en_route');
      db.updateRequestProgress(plan.requestId, { status: 'in_progress' });
    });
    tx();

    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'mission_en_route',
      message: `Mission ${plan.id.slice(0, 8)} is now EN ROUTE.`,
    });
    broadcastState();
    return res.json({ plan: db.getPlan(plan.id) });
  });

  app.post('/api/plans/:id/deliver', (req: Request, res: Response) => {
    const plan = db.getPlan(paramId(req));
    if (!plan) return res.status(404).json({ error: 'Dispatch plan not found' });
    if (plan.status !== 'en_route') {
      return res.status(409).json({
        error: `Plan must be en_route before marking delivered (current: ${plan.status})`,
      });
    }

    const request = db.getRequest(plan.requestId);
    const camp = request ? db.getCamp(request.campId) : undefined;
    const supplier = db.getSupplier(plan.supplierId);
    const vehicle = db.getVehicle(plan.vehicleId);
    if (!request || !camp || !supplier || !vehicle) {
      return res.status(409).json({ error: 'Related camp, supplier, or vehicle missing' });
    }

    const tx = db.db.transaction(() => {
      db.deductSupplierStock(supplier.id, plan.item, plan.allocatedQty);
      db.updatePlan(plan.id, { status: 'delivered', atRisk: false, riskReason: null });
      db.updateVehicleStatus(vehicle.id, 'idle');
      db.updateVehiclePosition(vehicle.id, camp.lat, camp.lng, new Date().toISOString());

      const newFulfilled = request.fulfilledQty + plan.allocatedQty;
      const newStatus = newFulfilled >= request.quantity ? 'delivered' : 'partial';
      db.updateRequestProgress(request.id, {
        fulfilledQty: newFulfilled,
        status: newStatus,
      });
    });
    tx();

    eventBus.emit('log', {
      agent: 'System',
      level: 'success',
      action: 'mission_delivered',
      message: `Delivered ${plan.allocatedQty} ${plan.item} to "${camp.name}". Stock deducted from "${supplier.name}" and "${vehicle.name}" is now idle at camp.`,
    });
    broadcastState();
    return res.json({
      plan: db.getPlan(plan.id),
      request: db.getRequest(request.id),
      vehicle: db.getVehicle(vehicle.id),
    });
  });

  app.post('/api/plans/:id/reroute', async (req: Request, res: Response) => {
    const plan = db.getPlan(paramId(req));
    if (!plan) return res.status(404).json({ error: 'Dispatch plan not found' });
    if (plan.status !== 'proposed' && plan.status !== 'approved' && plan.status !== 'en_route') {
      return res.status(409).json({
        error: `Cannot reroute plan in status "${plan.status}"`,
      });
    }

    const request = db.getRequest(plan.requestId);
    const camp = request ? db.getCamp(request.campId) : undefined;
    const supplier = db.getSupplier(plan.supplierId);
    const vehicle = db.getVehicle(plan.vehicleId);
    if (!camp || !supplier || !vehicle) {
      return res.status(404).json({ error: 'Related entities not found for rerouting' });
    }

    const waypoints: [number, number][] =
      plan.status === 'en_route'
        ? [
            [vehicle.lat, vehicle.lng],
            [camp.lat, camp.lng],
          ]
        : [
            [vehicle.lat, vehicle.lng],
            [supplier.lat, supplier.lng],
            [camp.lat, camp.lng],
          ];

    const routeRes = await routingAgent.findSafeMultiStopRoute(waypoints, db.listHazards());
    if (routeRes.status === 'blocked') {
      db.updatePlan(plan.id, {
        atRisk: true,
        safetyPassed: false,
        riskReason: routeRes.reason,
      });
      broadcastState();
      return res.status(409).json({ error: routeRes.reason });
    }

    db.updatePlan(plan.id, {
      routeCoords: routeRes.coords,
      distanceKm: routeRes.distanceKm,
      etaMinutes: routeRes.durationMinutes,
      detours: routeRes.detours,
      atRisk: false,
      riskReason: null,
      safetyPassed: true,
    });

    eventBus.emit('log', {
      agent: 'MonitorAgent',
      level: 'success',
      action: 'plan_rerouted',
      message: `Rerouted plan ${plan.id.slice(0, 8)} safely (${routeRes.distanceKm.toFixed(1)} km, ~${Math.round(routeRes.durationMinutes)} min, ${routeRes.detours} detour(s)).`,
    });
    broadcastState();
    return res.json({ plan: db.getPlan(plan.id) });
  });

  // --- Settings & Sample Scenario ---
  app.patch('/api/settings', (req: Request, res: Response) => {
    const parsed = settingsUpdateSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    db.setAutonomousMode(parsed.data.autonomousMode);
    eventBus.emit('log', {
      agent: 'ApprovalGate',
      level: parsed.data.autonomousMode ? 'warning' : 'info',
      action: 'autonomous_mode_toggled',
      message: `Autonomous mode ${parsed.data.autonomousMode ? 'ENABLED (plans passing all safety checks auto-approve)' : 'DISABLED (human approval required for every plan)'}.`,
    });
    broadcastState();
    return res.json({ settings: db.getSettings() });
  });

  app.post('/api/sample/load', (_req: Request, res: Response) => {
    const sample = buildSampleScenario();
    const tx = db.db.transaction(() => {
      db.clearAllDomainData();
      for (const s of sample.suppliers) db.insertSupplier(s);
      for (const c of sample.camps) db.insertCamp(c);
      for (const v of sample.vehicles) db.insertVehicle(v);
      for (const r of sample.requests) db.insertRequest(r);
    });
    tx();

    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'sample_scenario_loaded',
      message:
        'Loaded explicit SAMPLE SCENARIO (3 suppliers, 3 camps, 3 vehicles, 3 requests — tagged as sample data).',
    });
    broadcastState();
    return res.json({ state: db.getFullState(planningInProgress) });
  });

  app.post('/api/reset', (_req: Request, res: Response) => {
    db.clearAllDomainData();
    eventBus.emit('log', {
      agent: 'System',
      level: 'info',
      action: 'workspace_reset',
      message: 'Cleared all suppliers, camps, vehicles, hazards, requests, and plans.',
    });
    broadcastState();
    return res.json({ state: db.getFullState(planningInProgress) });
  });

  const startWeatherPolling = (intervalMs = 300_000) => {
    if (weatherPollingTimer) return;
    weatherPollingTimer = setInterval(() => {
      if (collectWeatherTargets().length > 0) {
        void refreshWeather();
      }
    }, intervalMs);
  };

  const stopWeatherPolling = () => {
    if (weatherPollingTimer) {
      clearInterval(weatherPollingTimer);
      weatherPollingTimer = null;
    }
  };

  const close = () => {
    stopWeatherPolling();
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    db.close();
  };

  return {
    app,
    db,
    eventBus,
    weatherAgent,
    startWeatherPolling,
    stopWeatherPolling,
    close,
  };
}
