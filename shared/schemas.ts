import { z } from 'zod';

export const SUPPLY_ITEMS = ['water', 'food', 'medicine', 'blankets'] as const;
export type SupplyItem = (typeof SUPPLY_ITEMS)[number];

export const REQUEST_PRIORITIES = ['critical', 'high', 'normal'] as const;
export type RequestPriority = (typeof REQUEST_PRIORITIES)[number];

export const VEHICLE_STATUSES = ['idle', 'assigned', 'en_route'] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

export const REQUEST_STATUSES = [
  'pending',
  'planned',
  'in_progress',
  'partial',
  'delivered',
  'held',
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const PLAN_STATUSES = [
  'proposed',
  'approved',
  'en_route',
  'delivered',
  'rejected',
  'blocked',
] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const WEATHER_RISKS = ['low', 'elevated', 'high', 'unknown'] as const;
export type WeatherRiskLevel = (typeof WEATHER_RISKS)[number];

export const AGENT_NAMES = [
  'WeatherAgent',
  'InventoryAgent',
  'RoutingAgent',
  'DispatchAgent',
  'MonitorAgent',
  'ApprovalGate',
  'System',
] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export const LOG_LEVELS = ['info', 'success', 'warning', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const finiteNumber = (label: string) =>
  z.coerce
    .number({ invalid_type_error: `${label} must be a number` })
    .finite(`${label} must be a finite number`);

export const latSchema = finiteNumber('Latitude')
  .min(-90, 'Latitude must be between -90 and 90')
  .max(90, 'Latitude must be between -90 and 90');

export const lngSchema = finiteNumber('Longitude')
  .min(-180, 'Longitude must be between -180 and 180')
  .max(180, 'Longitude must be between -180 and 180');

export const nameSchema = z
  .string({ required_error: 'Name is required', invalid_type_error: 'Name must be text' })
  .trim()
  .min(1, 'Name is required')
  .max(100, 'Name must be 100 characters or less');

export const nonNegIntSchema = (label: string) =>
  finiteNumber(label)
    .int(`${label} must be a whole integer`)
    .min(0, `${label} must be 0 or greater`);

export const positiveIntSchema = (label: string) =>
  finiteNumber(label)
    .int(`${label} must be a whole integer`)
    .min(1, `${label} must be at least 1`);

export const createSupplierSchema = z.object({
  name: nameSchema,
  lat: latSchema,
  lng: lngSchema,
  water: nonNegIntSchema('Water stock').default(0),
  food: nonNegIntSchema('Food stock').default(0),
  medicine: nonNegIntSchema('Medicine stock').default(0),
  blankets: nonNegIntSchema('Blankets stock').default(0),
});

export const updateSupplierStockSchema = z.object({
  water: nonNegIntSchema('Water stock'),
  food: nonNegIntSchema('Food stock'),
  medicine: nonNegIntSchema('Medicine stock'),
  blankets: nonNegIntSchema('Blankets stock'),
});

export const createCampSchema = z.object({
  name: nameSchema,
  lat: latSchema,
  lng: lngSchema,
  population: nonNegIntSchema('Population'),
});

export const createVehicleSchema = z.object({
  name: nameSchema,
  lat: latSchema,
  lng: lngSchema,
  capacity: positiveIntSchema('Vehicle capacity'),
});

export const updateVehiclePositionSchema = z.object({
  lat: latSchema,
  lng: lngSchema,
});

export const createHazardSchema = z.object({
  name: nameSchema,
  lat: latSchema,
  lng: lngSchema,
  radiusKm: finiteNumber('Hazard radius')
    .gt(0, 'Radius must be greater than 0 km')
    .lte(100, 'Radius cannot exceed 100 km'),
  active: z.boolean().optional().default(true),
  source: z.enum(['manual', 'weather_suggestion', 'sample']).optional().default('manual'),
});

export const toggleHazardSchema = z.object({
  active: z.boolean(),
});

export const createRequestSchema = z.object({
  campId: z.string().trim().min(1, 'Relief camp is required'),
  item: z.enum(SUPPLY_ITEMS, { errorMap: () => ({ message: 'Invalid supply item' }) }),
  quantity: positiveIntSchema('Request quantity'),
  priority: z.enum(REQUEST_PRIORITIES, { errorMap: () => ({ message: 'Invalid priority' }) }).default('normal'),
});

export const settingsUpdateSchema = z.object({
  autonomousMode: z.boolean(),
});

export interface Supplier {
  id: string;
  name: string;
  lat: number;
  lng: number;
  water: number;
  food: number;
  medicine: number;
  blankets: number;
  isSample: boolean;
  createdAt: string;
}

export interface Camp {
  id: string;
  name: string;
  lat: number;
  lng: number;
  population: number;
  isSample: boolean;
  createdAt: string;
}

export interface Vehicle {
  id: string;
  name: string;
  lat: number;
  lng: number;
  capacity: number;
  status: VehicleStatus;
  lastManualUpdateAt: string | null;
  isSample: boolean;
  createdAt: string;
}

export interface Hazard {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusKm: number;
  active: boolean;
  source: 'manual' | 'weather_suggestion' | 'sample';
  isSample: boolean;
  createdAt: string;
}

export interface ReliefRequest {
  id: string;
  campId: string;
  item: SupplyItem;
  quantity: number;
  fulfilledQty: number;
  priority: RequestPriority;
  status: RequestStatus;
  holdReason: string | null;
  isSample: boolean;
  createdAt: string;
}

export interface DispatchPlan {
  id: string;
  requestId: string;
  vehicleId: string;
  supplierId: string;
  item: SupplyItem;
  allocatedQty: number;
  shortfallQty: number;
  distanceKm: number;
  etaMinutes: number;
  detours: number;
  routeCoords: [number, number][];
  status: PlanStatus;
  atRisk: boolean;
  riskReason: string | null;
  safetyPassed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WeatherReading {
  locationKey: string;
  entityType: 'supplier' | 'camp' | 'vehicle';
  entityId: string;
  entityName: string;
  lat: number;
  lng: number;
  precipitationMm: number | null;
  windSpeedKmh: number | null;
  windGustsKmh: number | null;
  temperatureC: number | null;
  humidityPct: number | null;
  weatherCode: number | null;
  weeklyRainSumMm: number | null;
  weeklyTempMaxC: number | null;
  weeklyTempMinC: number | null;
  climateSummary: string;
  riskLevel: WeatherRiskLevel;
  riskReason: string;
  fetchedAt: string | null;
  stale: boolean;
  errorMessage: string | null;
}

export type DisasterHazardType =
  | 'flood_deluge'
  | 'thunderstorm'
  | 'cyclone_wind'
  | 'extreme_heat';

export type AlertSeverity = 'watch' | 'warning' | 'critical';

export interface EarlyWarningAlert {
  id: string;
  locationKey: string;
  entityType: 'supplier' | 'camp' | 'vehicle';
  entityId: string;
  entityName: string;
  lat: number;
  lng: number;
  hazardType: DisasterHazardType;
  severity: AlertSeverity;
  title: string;
  message: string;
  leadTimeHours: number;
  expectedAt: string;
  metricSummary: string;
  acknowledged: boolean;
  createdAt: string;
}

export interface AgentLogEntry {
  id: number;
  timestamp: string;
  agent: AgentName;
  level: LogLevel;
  action: string;
  message: string;
  metadata: Record<string, unknown> | null;
}

export interface AppSettings {
  autonomousMode: boolean;
}

export interface AppState {
  suppliers: Supplier[];
  camps: Camp[];
  vehicles: Vehicle[];
  hazards: Hazard[];
  requests: ReliefRequest[];
  plans: DispatchPlan[];
  weather: WeatherReading[];
  alerts: EarlyWarningAlert[];
  logs: AgentLogEntry[];
  settings: AppSettings;
  sampleDataActive: boolean;
  planningInProgress: boolean;
}

export function formatZodErrors(err: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_root';
    if (!fieldErrors[key]) {
      fieldErrors[key] = issue.message;
    }
  }
  return fieldErrors;
}
