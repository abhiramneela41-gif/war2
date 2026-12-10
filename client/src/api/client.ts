import type { AppState, SupplyItem } from '@shared/schemas.js';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly fieldErrors?: Record<string, string>,
  ) {
    super(message);
  }
}

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError('Network offline or backend unreachable. Check connection.', 0);
  }

  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    throw new ApiError(
      typeof data.error === 'string' ? data.error : `Request failed (HTTP ${res.status})`,
      res.status,
      (data.fieldErrors as Record<string, string> | undefined) ?? undefined,
    );
  }

  return data as T;
}

export const api = {
  getState: () => requestJson<AppState>('/api/state'),

  createSupplier: (body: {
    name: string;
    lat: number;
    lng: number;
    water: number;
    food: number;
    medicine: number;
    blankets: number;
  }) => requestJson('/api/suppliers', { method: 'POST', body: JSON.stringify(body) }),

  updateSupplierStock: (
    id: string,
    body: { water: number; food: number; medicine: number; blankets: number },
  ) => requestJson(`/api/suppliers/${id}/stock`, { method: 'PATCH', body: JSON.stringify(body) }),

  deleteSupplier: (id: string) =>
    requestJson(`/api/suppliers/${id}`, { method: 'DELETE' }),

  createCamp: (body: { name: string; lat: number; lng: number; population: number }) =>
    requestJson('/api/camps', { method: 'POST', body: JSON.stringify(body) }),

  deleteCamp: (id: string) => requestJson(`/api/camps/${id}`, { method: 'DELETE' }),

  createVehicle: (body: { name: string; lat: number; lng: number; capacity: number }) =>
    requestJson('/api/vehicles', { method: 'POST', body: JSON.stringify(body) }),

  updateVehiclePosition: (id: string, body: { lat: number; lng: number }) =>
    requestJson(`/api/vehicles/${id}/position`, { method: 'PATCH', body: JSON.stringify(body) }),

  deleteVehicle: (id: string) => requestJson(`/api/vehicles/${id}`, { method: 'DELETE' }),

  createHazard: (body: {
    name: string;
    lat: number;
    lng: number;
    radiusKm: number;
    active?: boolean;
    source?: 'manual' | 'weather_suggestion' | 'sample';
  }) => requestJson('/api/hazards', { method: 'POST', body: JSON.stringify(body) }),

  toggleHazard: (id: string, active: boolean) =>
    requestJson(`/api/hazards/${id}`, { method: 'PATCH', body: JSON.stringify({ active }) }),

  deleteHazard: (id: string) => requestJson(`/api/hazards/${id}`, { method: 'DELETE' }),

  createRequest: (body: {
    campId: string;
    item: SupplyItem;
    quantity: number;
    priority: 'critical' | 'high' | 'normal';
  }) => requestJson('/api/requests', { method: 'POST', body: JSON.stringify(body) }),

  refreshWeather: () =>
    requestJson<{
      weather: AppState['weather'];
      alerts: AppState['alerts'];
      stale: boolean;
      error: string | null;
    }>('/api/weather/refresh', { method: 'POST' }),

  ackAlert: (id: string) =>
    requestJson(`/api/alerts/${encodeURIComponent(id)}/ack`, { method: 'POST' }),

  planDispatch: () =>
    requestJson<{ plansCreated: number; state: AppState }>('/api/dispatch/plan', {
      method: 'POST',
    }),

  approvePlan: (id: string) =>
    requestJson(`/api/plans/${id}/approve`, { method: 'POST' }),

  rejectPlan: (id: string) =>
    requestJson(`/api/plans/${id}/reject`, { method: 'POST' }),

  markEnRoute: (id: string) =>
    requestJson(`/api/plans/${id}/en-route`, { method: 'POST' }),

  markDelivered: (id: string) =>
    requestJson(`/api/plans/${id}/deliver`, { method: 'POST' }),

  reroutePlan: (id: string) =>
    requestJson(`/api/plans/${id}/reroute`, { method: 'POST' }),

  setAutonomousMode: (autonomousMode: boolean) =>
    requestJson('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ autonomousMode }),
    }),

  loadSampleScenario: () =>
    requestJson<{ state: AppState }>('/api/sample/load', { method: 'POST' }),

  resetAll: () => requestJson<{ state: AppState }>('/api/reset', { method: 'POST' }),
};
