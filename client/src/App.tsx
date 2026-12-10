import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CloudRain,
  Download,
  MapPin,
  Navigation,
  Package,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Truck,
  XCircle,
} from 'lucide-react';
import type {
  AppState,
  DispatchPlan,
  EarlyWarningAlert,
  Vehicle,
  WeatherReading,
} from '@shared/schemas.js';
import { api, ApiError } from './api/client.js';
import { ReliefMap, type MapMode } from './components/ReliefMap.js';
import { EntityModal, type ModalState } from './components/EntityModal.js';
import { formatTimeShort } from './utils/sanitize.js';

type ActiveTab = 'dispatch' | 'weather' | 'assets' | 'logs';

const EMPTY_STATE: AppState = {
  suppliers: [],
  camps: [],
  vehicles: [],
  hazards: [],
  requests: [],
  plans: [],
  weather: [],
  alerts: [],
  logs: [],
  settings: { autonomousMode: false },
  sampleDataActive: false,
  planningInProgress: false,
};

export function App() {
  const [state, setState] = useState<AppState>(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [sseConnected, setSseConnected] = useState(false);
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('dispatch');
  const [mapMode, setMapMode] = useState<MapMode>('inspect');
  const [movingVehicle, setMovingVehicle] = useState<Vehicle | null>(null);
  const [modal, setModal] = useState<ModalState>({ type: 'closed' });
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [fitTriggerKey, setFitTriggerKey] = useState('init');

  const showToast = useCallback((kind: 'success' | 'error', text: string) => {
    setToast({ kind, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const fetchInitialState = useCallback(async () => {
    try {
      const s = await api.getState();
      setState(s);
      setOfflineError(null);
    } catch (err) {
      setOfflineError(err instanceof Error ? err.message : 'Unable to reach backend API');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchInitialState();
    const es = new EventSource('/api/events');
    es.onopen = () => {
      setSseConnected(true);
      setOfflineError(null);
    };
    es.addEventListener('state', (ev) => {
      try {
        const next = JSON.parse((ev as MessageEvent).data) as AppState;
        setState(next);
        setOfflineError(null);
      } catch {
        // ignore malformed event
      }
    });
    es.addEventListener('log', (ev) => {
      try {
        const logEntry = JSON.parse((ev as MessageEvent).data);
        setState((prev) => {
          if (prev.logs.some((l) => l.id === logEntry.id)) return prev;
          return { ...prev, logs: [logEntry, ...prev.logs].slice(0, 150) };
        });
      } catch {
        // ignore
      }
    });
    es.onerror = () => {
      setSseConnected(false);
    };
    return () => es.close();
  }, [fetchInitialState]);

  const activeAlerts = useMemo(
    () => state.alerts.filter((a) => !a.acknowledged),
    [state.alerts],
  );

  const selectedPlan = useMemo(
    () => state.plans.find((p) => p.id === selectedPlanId) ?? null,
    [state.plans, selectedPlanId],
  );

  // KPIs
  const kpis = useMemo(() => {
    const deliveredRequests = state.requests.filter((r) => r.status === 'delivered').length;
    const totalStock = state.suppliers.reduce(
      (sum, s) => sum + s.water + s.food + s.medicine + s.blankets,
      0,
    );
    const freeVehicles = state.vehicles.filter((v) => v.status === 'idle').length;
    const routesAtRisk = state.plans.filter(
      (p) =>
        p.atRisk &&
        (p.status === 'proposed' || p.status === 'approved' || p.status === 'en_route'),
    ).length;
    return {
      deliveredRequests,
      totalRequests: state.requests.length,
      totalStock,
      freeVehicles,
      totalVehicles: state.vehicles.length,
      routesAtRisk,
    };
  }, [state]);

  // First-run walkthrough progress
  const walkthrough = useMemo(() => {
    const hasEntities =
      state.suppliers.length > 0 && state.camps.length > 0 && state.vehicles.length > 0;
    const hasWeather = state.weather.some((w) => w.fetchedAt !== null);
    const hasPlans = state.plans.length > 0;
    const hasApproved = state.plans.some(
      (p) => p.status === 'approved' || p.status === 'en_route' || p.status === 'delivered',
    );
    const hasDelivered = state.plans.some((p) => p.status === 'delivered');
    return [
      { label: 'Load sample scenario', done: hasEntities },
      { label: 'Weather agent', done: hasWeather },
      { label: 'Plan dispatch', done: hasPlans },
      { label: 'Approve', done: hasApproved },
      { label: 'Mark delivered', done: hasDelivered },
    ];
  }, [state]);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (busyAction) return;
    try {
      setBusyAction(key);
      await fn();
      await fetchInitialState();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Action failed';
      showToast('error', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleMapClick = (lat: number, lng: number) => {
    if (mapMode === 'add_supplier') {
      setModal({ type: 'add_supplier', lat, lng });
      setMapMode('inspect');
    } else if (mapMode === 'add_camp') {
      setModal({ type: 'add_camp', lat, lng });
      setMapMode('inspect');
    } else if (mapMode === 'add_vehicle') {
      setModal({ type: 'add_vehicle', lat, lng });
      setMapMode('inspect');
    } else if (mapMode === 'add_hazard') {
      setModal({ type: 'add_hazard', lat, lng, source: 'manual' });
      setMapMode('inspect');
    } else if (mapMode === 'move_vehicle' && movingVehicle) {
      setModal({ type: 'move_vehicle', vehicle: movingVehicle, lat, lng });
      setMapMode('inspect');
      setMovingVehicle(null);
    }
  };

  const campNameById = useMemo(
    () => new Map(state.camps.map((c) => [c.id, c.name])),
    [state.camps],
  );
  const supplierNameById = useMemo(
    () => new Map(state.suppliers.map((s) => [s.id, s.name])),
    [state.suppliers],
  );
  const vehicleNameById = useMemo(
    () => new Map(state.vehicles.map((v) => [v.id, v.name])),
    [state.vehicles],
  );
  const requestById = useMemo(
    () => new Map(state.requests.map((r) => [r.id, r])),
    [state.requests],
  );

  const weatherBadge = (w: WeatherReading) => {
    if (w.riskLevel === 'high') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/50 bg-rose-950/70 px-2 py-0.5 text-[11px] font-semibold text-rose-300">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" /> HIGH RISK
        </span>
      );
    }
    if (w.riskLevel === 'elevated') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-950/70 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" /> ELEVATED
        </span>
      );
    }
    if (w.riskLevel === 'low') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-950/60 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
          <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> LOW
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
        UNKNOWN
      </span>
    );
  };

  const renderPlanCard = (plan: DispatchPlan) => {
    const req = requestById.get(plan.requestId);
    const campName = req ? campNameById.get(req.campId) ?? 'Unknown camp' : 'Unknown camp';
    const supName = supplierNameById.get(plan.supplierId) ?? 'Unknown supplier';
    const vehName = vehicleNameById.get(plan.vehicleId) ?? 'Unknown vehicle';
    const isSelected = selectedPlanId === plan.id;

    return (
      <div
        key={plan.id}
        data-testid={`plan-card-${plan.id}`}
        className={`rounded-xl border p-3 transition ${
          plan.status === 'blocked'
            ? 'border-rose-500/50 bg-rose-950/20'
            : plan.atRisk
              ? 'border-amber-500/60 bg-amber-950/20'
              : isSelected
                ? 'border-sky-500 bg-slate-900'
                : 'border-slate-800 bg-slate-900/70'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-100">
                {plan.allocatedQty} {plan.item}
              </span>
              {req && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                    req.priority === 'critical'
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                      : req.priority === 'high'
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                  }`}
                >
                  {req.priority}
                </span>
              )}
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-300">
                {plan.status.replace('_', ' ')}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-300">
              {vehName} &rarr; {supName} &rarr; <strong className="text-slate-100">{campName}</strong>
            </p>
          </div>

          {plan.routeCoords.length >= 2 && (
            <button
              type="button"
              onClick={() => setSelectedPlanId(isSelected ? null : plan.id)}
              className={`rounded-md border px-2 py-1 text-[11px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                isSelected
                  ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              {isSelected ? 'Hide route' : 'Show route'}
            </button>
          )}
        </div>

        <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-slate-400">
          <span>Dist: {plan.distanceKm.toFixed(1)} km</span>
          <span>ETA: ~{Math.round(plan.etaMinutes)} min</span>
          <span>Detours: {plan.detours}</span>
          {plan.shortfallQty > 0 && (
            <span className="font-medium text-amber-300">Shortfall: {plan.shortfallQty}</span>
          )}
        </div>

        {plan.atRisk && plan.riskReason && (
          <div className="mt-2 flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-950/40 px-2.5 py-1.5 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{plan.riskReason}</span>
          </div>
        )}

        <div className="mt-3 flex flex-wrap gap-2">
          {plan.atRisk &&
            (plan.status === 'proposed' ||
              plan.status === 'approved' ||
              plan.status === 'en_route') && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  runAction(`reroute-${plan.id}`, async () => {
                    await api.reroutePlan(plan.id);
                    setSelectedPlanId(plan.id);
                    showToast('success', 'Route recalculated safely around active hazards.');
                  })
                }
                className="rounded-md bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                Reroute
              </button>
            )}

          {plan.status === 'proposed' && (
            <>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  runAction(`approve-${plan.id}`, async () => {
                    await api.approvePlan(plan.id);
                    showToast('success', 'Dispatch plan approved.');
                  })
                }
                className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                Approve
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  runAction(`reject-${plan.id}`, async () => {
                    await api.rejectPlan(plan.id);
                    showToast('success', 'Plan rejected and resources released.');
                  })
                }
                className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-700 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                Reject
              </button>
            </>
          )}

          {plan.status === 'approved' && (
            <>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  runAction(`enroute-${plan.id}`, async () => {
                    await api.markEnRoute(plan.id);
                    showToast('success', 'Mission marked En Route.');
                  })
                }
                className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                En route
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  runAction(`cancel-${plan.id}`, async () => {
                    await api.rejectPlan(plan.id);
                    showToast('success', 'Approved plan cancelled.');
                  })
                }
                className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-700 disabled:opacity-50"
              >
                Cancel
              </button>
            </>
          )}

          {plan.status === 'en_route' && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                runAction(`deliver-${plan.id}`, async () => {
                  await api.markDelivered(plan.id);
                  showToast('success', 'Delivery confirmed! Stock and vehicle position updated.');
                })
              }
              className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              Mark delivered
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100 lg:h-screen lg:overflow-hidden">
      {/* Top Header + KPI Strip */}
      <header className="border-b border-slate-800 bg-slate-900/95 px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-600 font-bold text-white shadow">
              RS
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-white">ReliefSwarm</h1>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    sseConnected
                      ? 'border border-emerald-500/40 bg-emerald-950/60 text-emerald-300'
                      : 'border border-rose-500/40 bg-rose-950/60 text-rose-300'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      sseConnected ? 'bg-emerald-400' : 'bg-rose-400'
                    }`}
                  />
                  {sseConnected ? 'Live SSE' : 'Offline'}
                </span>
                {state.sampleDataActive && (
                  <span className="rounded-full border border-amber-500/50 bg-amber-500/20 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                    SAMPLE DATA ACTIVE
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                Multi-Agent Disaster Supply Coordination (Human-in-the-loop)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                runAction('sample', async () => {
                  await api.loadSampleScenario();
                  setFitTriggerKey(`sample-${Date.now()}`);
                  showToast('success', 'Loaded sample scenario (clearly tagged as sample data).');
                })
              }
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <Package className="h-3.5 w-3.5" aria-hidden="true" />
              Load sample scenario
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={state.settings.autonomousMode}
              onClick={() =>
                runAction('autonomous', async () => {
                  const next = !state.settings.autonomousMode;
                  await api.setAutonomousMode(next);
                  showToast(
                    'success',
                    next
                      ? 'Autonomous mode ON: safe plans auto-approve.'
                      : 'Autonomous mode OFF: manual approval required.',
                  );
                })
              }
              disabled={busyAction !== null}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                state.settings.autonomousMode
                  ? 'border-emerald-500 bg-emerald-600/25 text-emerald-200'
                  : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {state.settings.autonomousMode ? (
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Autonomous: {state.settings.autonomousMode ? 'ON' : 'OFF'}
            </button>

            <a
              href="/api/export"
              download="reliefswarm-state.json"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export JSON
            </a>

            <button
              type="button"
              onClick={() =>
                runAction('reset', async () => {
                  await api.resetAll();
                  setSelectedPlanId(null);
                  showToast('success', 'Workspace cleared.');
                })
              }
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              title="Clear all data"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5">
            <div className="text-[11px] text-slate-400">Requests Done</div>
            <div className="text-sm font-bold text-slate-100" data-testid="kpi-requests">
              {kpis.deliveredRequests} / {kpis.totalRequests}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5">
            <div className="text-[11px] text-slate-400">Total Stock</div>
            <div className="text-sm font-bold text-sky-300" data-testid="kpi-stock">
              {kpis.totalStock} units
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5">
            <div className="text-[11px] text-slate-400">Free Vehicles</div>
            <div className="text-sm font-bold text-emerald-300" data-testid="kpi-vehicles">
              {kpis.freeVehicles} / {kpis.totalVehicles}
            </div>
          </div>
          <div
            className={`rounded-lg border px-3 py-1.5 ${
              kpis.routesAtRisk > 0
                ? 'border-amber-500/60 bg-amber-950/40'
                : 'border-slate-800 bg-slate-950/70'
            }`}
          >
            <div className="text-[11px] text-slate-400">Routes at Risk</div>
            <div
              className={`text-sm font-bold ${
                kpis.routesAtRisk > 0 ? 'text-amber-300' : 'text-slate-100'
              }`}
              data-testid="kpi-risk"
            >
              {kpis.routesAtRisk}
            </div>
          </div>
        </div>
      </header>

      {activeAlerts.length > 0 && (
        <section
          aria-label="Pre-Disaster Early Warning Alerts"
          className="border-b border-amber-500/40 bg-amber-950/35 px-4 py-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/50 bg-rose-950/70 px-2 py-0.5 text-[11px] font-bold uppercase text-rose-200">
                <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                {activeAlerts.length} Pre-Disaster Alert{activeAlerts.length > 1 ? 's' : ''}
              </span>
              <span className="font-semibold text-amber-100">{activeAlerts[0].title}</span>
              <span className="text-amber-200/90">
                In ~{activeAlerts[0].leadTimeHours}h &bull; {activeAlerts[0].metricSummary}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveTab('weather')}
                className="rounded border border-amber-500/50 bg-amber-900/40 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-900/70"
              >
                View Climate &amp; Alerts
              </button>
              <button
                type="button"
                onClick={() =>
                  setModal({
                    type: 'add_hazard',
                    lat: activeAlerts[0].lat,
                    lng: activeAlerts[0].lng,
                    defaultName: `Preventive: ${activeAlerts[0].entityName}`,
                    source: 'weather_suggestion',
                  })
                }
                className="rounded border border-rose-500/50 bg-rose-950/70 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-900/70"
              >
                Mark preventive hazard
              </button>
              <button
                type="button"
                onClick={() =>
                  runAction(`ack-${activeAlerts[0].id}`, async () => {
                    await api.ackAlert(activeAlerts[0].id);
                  })
                }
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
              >
                Acknowledge
              </button>
            </div>
          </div>
        </section>
      )}

      {(offlineError || toast) && (
        <div className="px-4 pt-2">
          {offlineError && (
            <div
              role="alert"
              className="mb-1 flex items-center justify-between rounded-lg border border-rose-500/50 bg-rose-950/70 px-3 py-2 text-xs text-rose-200"
            >
              <span>{offlineError}</span>
              <button
                type="button"
                onClick={() => void fetchInitialState()}
                className="underline hover:text-white"
              >
                Retry
              </button>
            </div>
          )}
          {toast && (
            <div
              role="status"
              className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                toast.kind === 'error'
                  ? 'border-rose-500/50 bg-rose-950/70 text-rose-200'
                  : 'border-emerald-500/50 bg-emerald-950/70 text-emerald-200'
              }`}
            >
              <span>{toast.text}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                aria-label="Dismiss notification"
                className="ml-3 text-slate-300 hover:text-white"
              >
                ✕
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Responsive Workspace: Map top on mobile, sidebar left + full-height map right on desktop */}
      <main className="flex flex-1 flex-col lg:flex-row lg:overflow-hidden">
        {/* Map Section (top on mobile, right on desktop via order) */}
        <section
          aria-label="Interactive Operations Map"
          className="relative order-1 h-[44vh] min-h-[300px] w-full border-b border-slate-800 lg:order-2 lg:h-full lg:flex-1 lg:border-b-0 lg:border-l"
        >
          {/* Map Action Toolbar */}
          <div className="absolute right-3 top-3 z-[400] flex flex-wrap gap-1.5 rounded-xl border border-slate-700/90 bg-slate-900/95 p-1.5 shadow-xl">
            {(
              [
                ['inspect', 'Inspect'],
                ['add_supplier', '+ Supplier'],
                ['add_camp', '+ Camp'],
                ['add_vehicle', '+ Vehicle'],
                ['add_hazard', '+ Hazard'],
              ] as Array<[MapMode, string]>
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMovingVehicle(null);
                  setMapMode(m);
                }}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                  mapMode === m
                    ? 'bg-sky-600 text-white'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <ReliefMap
            suppliers={state.suppliers}
            camps={state.camps}
            vehicles={state.vehicles}
            hazards={state.hazards}
            selectedPlan={selectedPlan}
            mode={mapMode}
            onMapClick={handleMapClick}
            fitTriggerKey={fitTriggerKey}
          />
        </section>

        {/* Sidebar Section */}
        <aside
          aria-label="Operations Sidebar"
          className="order-2 flex w-full flex-col bg-slate-950 lg:order-1 lg:h-full lg:w-[470px] lg:shrink-0 lg:overflow-hidden"
        >
          {/* First-run walkthrough */}
          <div className="border-b border-slate-800 bg-slate-900/60 px-3 py-2">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Operations Walkthrough
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {walkthrough.map((step, idx) => (
                <span
                  key={step.label}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 ${
                    step.done
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'bg-slate-800 text-slate-300 border border-slate-700'
                  }`}
                >
                  {step.done ? '✓' : `${idx + 1}.`} {step.label}
                </span>
              ))}
            </div>
          </div>

          {/* Tabs */}
          <div
            role="tablist"
            aria-label="Workspace Sections"
            className="grid grid-cols-4 border-b border-slate-800 bg-slate-900"
          >
            {(
              [
                ['dispatch', 'Dispatch', Navigation],
                ['weather', 'Weather', CloudRain],
                ['assets', 'Assets', Truck],
                ['logs', 'Agent Log', Activity],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                role="tab"
                aria-selected={activeTab === id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex items-center justify-center gap-1.5 border-b-2 py-2.5 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400 ${
                  activeTab === id
                    ? 'border-sky-500 bg-slate-950 text-sky-300'
                    : 'border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{label}</span>
                {id === 'weather' && activeAlerts.length > 0 && (
                  <span className="rounded-full bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white">
                    {activeAlerts.length}
                  </span>
                )}
              </button>
            ))}
          </div>

          {/* Tab Panel Content */}
          <div className="flex-1 overflow-y-auto p-3">
            {loading ? (
              <div className="py-10 text-center text-xs text-slate-400">Loading ReliefSwarm...</div>
            ) : activeTab === 'dispatch' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null || state.planningInProgress}
                    onClick={() =>
                      runAction('plan-dispatch', async () => {
                        const res = await api.planDispatch();
                        if (res.plansCreated > 0 && res.state.plans.length > 0) {
                          setSelectedPlanId(res.state.plans[0].id);
                        }
                        showToast(
                          'success',
                          res.plansCreated > 0
                            ? `Dispatch Agent created ${res.plansCreated} plan(s).`
                            : 'No new dispatch plans needed or available.',
                        );
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white shadow hover:bg-sky-500 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    {state.planningInProgress || busyAction === 'plan-dispatch'
                      ? 'Planning...'
                      : 'Plan Dispatch'}
                  </button>

                  <button
                    type="button"
                    disabled={state.camps.length === 0}
                    onClick={() => setModal({ type: 'add_request', camps: state.camps })}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    New Request
                  </button>
                </div>

                {/* Plans List */}
                <section aria-label="Dispatch Plans" className="space-y-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Dispatch Plans ({state.plans.length})
                  </h2>
                  {state.plans.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-400">
                      No dispatch plans yet. Load the sample scenario or add assets, then click{' '}
                      <strong className="text-slate-200">Plan Dispatch</strong>.
                    </div>
                  ) : (
                    <div className="space-y-2">{state.plans.map(renderPlanCard)}</div>
                  )}
                </section>

                {/* Requests List */}
                <section aria-label="Relief Requests" className="space-y-2 pt-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Relief Requests ({state.requests.length})
                  </h2>
                  {state.requests.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-400">
                      No relief requests yet. Add a camp first, then create a supply request.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {state.requests.map((r) => (
                        <div
                          key={r.id}
                          data-testid={`request-card-${r.id}`}
                          className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-100">
                              {campNameById.get(r.campId) ?? r.campId}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                r.status === 'delivered'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : r.status === 'held'
                                    ? 'bg-rose-500/20 text-rose-300'
                                    : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              {r.status}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center justify-between text-slate-300">
                            <span>
                              {r.fulfilledQty}/{r.quantity} {r.item}
                            </span>
                            <span className="uppercase text-slate-400">Priority: {r.priority}</span>
                          </div>
                          {r.holdReason && (
                            <div className="mt-1.5 text-[11px] text-rose-300">{r.holdReason}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : activeTab === 'weather' ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Live Climate &amp; Early Warnings (Open-Meteo)
                    </h2>
                    <p className="text-[11px] text-slate-400">
                      72h pre-disaster forecast &amp; 7-day climate outlook. Human confirms hazards.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      runAction('weather', async () => {
                        const res = await api.refreshWeather();
                        if (res.stale && res.error) {
                          showToast('error', `Weather warning: ${res.error}`);
                        } else {
                          const newAlerts = res.alerts.filter((a) => !a.acknowledged).length;
                          showToast(
                            'success',
                            newAlerts > 0
                              ? `Live climate updated. ${newAlerts} pre-disaster alert(s) detected in next 72h.`
                              : 'Live climate & 72h forecast updated from Open-Meteo.',
                          );
                        }
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${busyAction === 'weather' ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    Refresh Climate
                  </button>
                </div>

                {/* Pre-Disaster Early Warning Alerts (Next 72h) */}
                <section aria-label="Pre-Disaster Alerts" className="space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                    Pre-Disaster Alerts — Next 72 Hours ({state.alerts.length})
                  </h3>
                  {state.alerts.length === 0 ? (
                    <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs text-slate-400">
                      No severe flood, thunderstorm, gale, or extreme heat warnings forecasted in the next 72 hours.
                    </div>
                  ) : (
                    state.alerts.map((a: EarlyWarningAlert) => (
                      <div
                        key={a.id}
                        data-testid={`alert-card-${a.id}`}
                        className={`rounded-xl border p-3 text-xs ${
                          a.acknowledged
                            ? 'border-slate-800 bg-slate-900/40 opacity-70'
                            : a.severity === 'critical'
                              ? 'border-rose-500/60 bg-rose-950/30'
                              : 'border-amber-500/50 bg-amber-950/25'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                  a.severity === 'critical'
                                    ? 'bg-rose-600 text-white'
                                    : a.severity === 'warning'
                                      ? 'bg-amber-600 text-white'
                                      : 'bg-sky-600 text-white'
                                }`}
                              >
                                {a.severity}
                              </span>
                              <span className="font-semibold text-slate-100">{a.title}</span>
                            </div>
                            <div className="mt-1 text-[11px] text-amber-200">
                              Expected in ~{a.leadTimeHours}h &bull; {a.metricSummary}
                            </div>
                          </div>
                          {a.acknowledged && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                              Ack
                            </span>
                          )}
                        </div>
                        <p className="mt-1.5 text-[11px] text-slate-300">{a.message}</p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setModal({
                                type: 'add_hazard',
                                lat: a.lat,
                                lng: a.lng,
                                defaultName: `Preventive: ${a.entityName}`,
                                source: 'weather_suggestion',
                              })
                            }
                            className="rounded-md border border-rose-500/50 bg-rose-950/60 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-900/70"
                          >
                            Mark preventive hazard
                          </button>
                          {!a.acknowledged && (
                            <button
                              type="button"
                              onClick={() =>
                                runAction(`ack-${a.id}`, async () => {
                                  await api.ackAlert(a.id);
                                  showToast('success', 'Early warning acknowledged.');
                                })
                              }
                              className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                            >
                              Acknowledge
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </section>

                {/* Per-location live climate + current conditions */}
                <section aria-label="Site Climate Conditions" className="space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Site Climate &amp; Current Risk ({state.weather.length})
                  </h3>
                  {state.weather.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-400">
                      No climate readings yet. Load sample scenario or add assets, then click{' '}
                      <strong className="text-slate-200">Refresh Climate</strong>.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {state.weather.map((w) => (
                        <div
                          key={w.locationKey}
                          className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 text-xs"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-semibold text-slate-100">{w.entityName}</div>
                              <div className="text-[11px] capitalize text-slate-400">
                                {w.entityType} &bull; ({w.lat.toFixed(3)}, {w.lng.toFixed(3)})
                              </div>
                            </div>
                            {weatherBadge(w)}
                          </div>

                          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-slate-300 sm:grid-cols-3">
                            <span>
                              Temp:{' '}
                              {w.temperatureC !== null ? `${w.temperatureC.toFixed(1)} °C` : 'N/A'}
                            </span>
                            <span>
                              Humidity:{' '}
                              {w.humidityPct !== null ? `${Math.round(w.humidityPct)}%` : 'N/A'}
                            </span>
                            <span>
                              Rain:{' '}
                              {w.precipitationMm !== null
                                ? `${w.precipitationMm.toFixed(1)} mm/h`
                                : 'N/A'}
                            </span>
                            <span>
                              Wind:{' '}
                              {w.windSpeedKmh !== null
                                ? `${w.windSpeedKmh.toFixed(1)} km/h`
                                : 'N/A'}
                            </span>
                            <span>
                              Gusts:{' '}
                              {w.windGustsKmh !== null
                                ? `${w.windGustsKmh.toFixed(1)} km/h`
                                : 'N/A'}
                            </span>
                            <span>WMO: {w.weatherCode ?? 'N/A'}</span>
                          </div>
                          {w.climateSummary && (
                            <div className="mt-1.5 rounded bg-slate-950/60 px-2 py-1 text-[11px] text-sky-200">
                              7-Day Climate: {w.climateSummary}
                            </div>
                          )}
                          <div className="mt-1 text-[11px] text-slate-400">{w.riskReason}</div>

                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[10px] text-slate-400">
                              {w.stale ? 'STALE • ' : ''}
                              Updated: {formatTimeShort(w.fetchedAt)}
                            </span>
                            {(w.riskLevel === 'high' || w.riskLevel === 'elevated') && (
                              <button
                                type="button"
                                onClick={() =>
                                  setModal({
                                    type: 'add_hazard',
                                    lat: w.lat,
                                    lng: w.lng,
                                    defaultName: `Weather Hazard (${w.entityName})`,
                                    source: 'weather_suggestion',
                                  })
                                }
                                className="rounded-md border border-rose-500/50 bg-rose-950/60 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-900/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                              >
                                Mark hazard here
                              </button>
                            )}
                          </div>
                          {w.errorMessage && (
                            <div className="mt-1.5 text-[11px] text-amber-300">{w.errorMessage}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : activeTab === 'assets' ? (
              <div className="space-y-4">
                {/* Hazards */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Hazard Zones ({state.hazards.length})
                    </h2>
                    <button
                      type="button"
                      onClick={() => setMapMode('add_hazard')}
                      className="text-[11px] font-medium text-sky-400 hover:underline"
                    >
                      + Click map to add
                    </button>
                  </div>
                  {state.hazards.length === 0 ? (
                    <p className="text-xs text-slate-500">No hazard zones reported.</p>
                  ) : (
                    state.hazards.map((h) => (
                      <div
                        key={h.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-slate-100">{h.name}</div>
                          <div className="text-[11px] text-slate-400">
                            {h.radiusKm} km radius &bull; {h.active ? 'ACTIVE' : 'Cleared'}
                          </div>
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              runAction(`tog-haz-${h.id}`, async () => {
                                await api.toggleHazard(h.id, !h.active);
                              })
                            }
                            className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                          >
                            {h.active ? 'Clear' : 'Reactivate'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              runAction(`del-haz-${h.id}`, async () => {
                                await api.deleteHazard(h.id);
                              })
                            }
                            aria-label={`Delete hazard ${h.name}`}
                            className="rounded border border-rose-500/30 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-950/60"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </section>

                {/* Suppliers */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Suppliers ({state.suppliers.length})
                    </h2>
                    <button
                      type="button"
                      onClick={() => setMapMode('add_supplier')}
                      className="text-[11px] font-medium text-sky-400 hover:underline"
                    >
                      + Click map to add
                    </button>
                  </div>
                  {state.suppliers.map((s) => (
                    <div
                      key={s.id}
                      className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-sky-300">{s.name}</span>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => setModal({ type: 'edit_stock', supplier: s })}
                            className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700"
                          >
                            Edit Stock
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              runAction(`del-sup-${s.id}`, async () => {
                                await api.deleteSupplier(s.id);
                              })
                            }
                            className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-950/60"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-300">
                        Water: {s.water} | Food: {s.food} | Med: {s.medicine} | Blankets: {s.blankets}
                      </div>
                    </div>
                  ))}
                </section>

                {/* Camps */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Relief Camps ({state.camps.length})
                    </h2>
                    <button
                      type="button"
                      onClick={() => setMapMode('add_camp')}
                      className="text-[11px] font-medium text-sky-400 hover:underline"
                    >
                      + Click map to add
                    </button>
                  </div>
                  {state.camps.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-emerald-300">{c.name}</div>
                        <div className="text-[11px] text-slate-400">Population: {c.population}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          runAction(`del-camp-${c.id}`, async () => {
                            await api.deleteCamp(c.id);
                          })
                        }
                        className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-950/60"
                      >
                        Delete
                      </button>
                    </div>
                  ))}
                </section>

                {/* Vehicles */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Fleet Vehicles ({state.vehicles.length})
                    </h2>
                    <button
                      type="button"
                      onClick={() => setMapMode('add_vehicle')}
                      className="text-[11px] font-medium text-sky-400 hover:underline"
                    >
                      + Click map to add
                    </button>
                  </div>
                  {state.vehicles.map((v) => (
                    <div
                      key={v.id}
                      className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-violet-300">{v.name}</span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                          {v.status}
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-400">
                        Capacity: {v.capacity} | Pos: ({v.lat.toFixed(3)}, {v.lng.toFixed(3)}) — Manual (no GPS)
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => setModal({ type: 'move_vehicle', vehicle: v })}
                          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700"
                        >
                          <MapPin className="h-3 w-3" aria-hidden="true" />
                          Manual Position
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMovingVehicle(v);
                            setMapMode('move_vehicle');
                            showToast('success', `Click map to set manual position for ${v.name}`);
                          }}
                          className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-sky-300 hover:bg-slate-700"
                        >
                          Pick on map
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            runAction(`del-veh-${v.id}`, async () => {
                              await api.deleteVehicle(v.id);
                            })
                          }
                          className="rounded border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-950/60"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </section>
              </div>
            ) : (
              /* Agent Log Panel */
              <div className="space-y-2" aria-label="Agent Audit Log">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Append-Only Agent Audit Log ({state.logs.length})
                </h2>
                {state.logs.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-400">
                    No agent decisions logged yet.
                  </div>
                ) : (
                  state.logs.map((log) => (
                    <div
                      key={log.id}
                      className={`rounded-lg border p-2.5 text-xs ${
                        log.level === 'error'
                          ? 'border-rose-500/40 bg-rose-950/30 text-rose-100'
                          : log.level === 'warning'
                            ? 'border-amber-500/40 bg-amber-950/25 text-amber-100'
                            : log.level === 'success'
                              ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-100'
                              : 'border-slate-800 bg-slate-900/60 text-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold text-sky-300">{log.agent}</span>
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center gap-1 font-semibold uppercase">
                            {log.level === 'error' && (
                              <XCircle className="h-3 w-3 text-rose-400" aria-hidden="true" />
                            )}
                            {log.level === 'warning' && (
                              <AlertTriangle className="h-3 w-3 text-amber-400" aria-hidden="true" />
                            )}
                            {log.level === 'success' && (
                              <CheckCircle2 className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                            )}
                            {log.level}
                          </span>
                          <span className="text-slate-400">{formatTimeShort(log.timestamp)}</span>
                        </div>
                      </div>
                      <p className="mt-1 leading-relaxed">{log.message}</p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </aside>
      </main>

      {/* Attribution Footer */}
      <footer className="border-t border-slate-800 bg-slate-900 px-4 py-1.5 text-[11px] text-slate-400">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            Map tiles: &copy;{' '}
            <a
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noreferrer"
              className="text-sky-400 hover:underline"
            >
              OpenStreetMap
            </a>{' '}
            contributors | Routing:{' '}
            <a
              href="https://project-osrm.org/"
              target="_blank"
              rel="noreferrer"
              className="text-sky-400 hover:underline"
            >
              OSRM
            </a>{' '}
            (non-commercial demo, &le;1 req/s) | Weather:{' '}
            <a
              href="https://open-meteo.com/"
              target="_blank"
              rel="noreferrer"
              className="text-sky-400 hover:underline"
            >
              Open-Meteo
            </a>
          </span>
          <span>No simulated telemetry • Human-in-the-loop safety gate</span>
        </div>
      </footer>

      <EntityModal
        modal={modal}
        onClose={() => setModal({ type: 'closed' })}
        onSuccess={(msg) => {
          showToast('success', msg);
          void fetchInitialState();
        }}
      />
    </div>
  );
}

export default App;
