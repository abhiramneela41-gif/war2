import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  AgentLogEntry,
  AgentName,
  AppSettings,
  AppState,
  Camp,
  DispatchPlan,
  EarlyWarningAlert,
  Hazard,
  LogLevel,
  ReliefRequest,
  Supplier,
  Vehicle,
  WeatherReading,
} from '../../../shared/schemas.js';

export class ReliefDatabase {
  public readonly db: Database.Database;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS suppliers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        water INTEGER NOT NULL DEFAULT 0,
        food INTEGER NOT NULL DEFAULT 0,
        medicine INTEGER NOT NULL DEFAULT 0,
        blankets INTEGER NOT NULL DEFAULT 0,
        is_sample INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS camps (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        population INTEGER NOT NULL DEFAULT 0,
        is_sample INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS vehicles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        capacity INTEGER NOT NULL,
        status TEXT NOT NULL,
        last_manual_update_at TEXT,
        is_sample INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hazards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        radius_km REAL NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        source TEXT NOT NULL DEFAULT 'manual',
        is_sample INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY,
        camp_id TEXT NOT NULL,
        item TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        fulfilled_qty INTEGER NOT NULL DEFAULT 0,
        priority TEXT NOT NULL,
        status TEXT NOT NULL,
        hold_reason TEXT,
        is_sample INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dispatch_plans (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        vehicle_id TEXT NOT NULL,
        supplier_id TEXT NOT NULL,
        item TEXT NOT NULL,
        allocated_qty INTEGER NOT NULL,
        shortfall_qty INTEGER NOT NULL,
        distance_km REAL NOT NULL,
        eta_minutes REAL NOT NULL,
        detours INTEGER NOT NULL,
        route_coords TEXT NOT NULL,
        status TEXT NOT NULL,
        at_risk INTEGER NOT NULL DEFAULT 0,
        risk_reason TEXT,
        safety_passed INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS weather_readings (
        location_key TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        entity_name TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        precipitation_mm REAL,
        wind_speed_kmh REAL,
        wind_gusts_kmh REAL,
        temperature_c REAL,
        humidity_pct REAL,
        weather_code INTEGER,
        weekly_rain_sum_mm REAL,
        weekly_temp_max_c REAL,
        weekly_temp_min_c REAL,
        climate_summary TEXT NOT NULL DEFAULT '',
        risk_level TEXT NOT NULL,
        risk_reason TEXT NOT NULL,
        fetched_at TEXT,
        stale INTEGER NOT NULL DEFAULT 0,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS early_warnings (
        id TEXT PRIMARY KEY,
        location_key TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        entity_name TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        hazard_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        lead_time_hours INTEGER NOT NULL,
        expected_at TEXT NOT NULL,
        metric_summary TEXT NOT NULL,
        acknowledged INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        agent TEXT NOT NULL,
        level TEXT NOT NULL,
        action TEXT NOT NULL,
        message TEXT NOT NULL,
        metadata TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const existingAuto = this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('autonomousMode') as { value: string } | undefined;
    if (!existingAuto) {
      this.db
        .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
        .run('autonomousMode', 'false');
    }

    // Safely migrate pre-existing weather_readings tables if new climate columns were added
    const cols = this.db.pragma('table_info(weather_readings)') as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    const alterStatements: Array<[string, string]> = [
      ['wind_gusts_kmh', 'ALTER TABLE weather_readings ADD COLUMN wind_gusts_kmh REAL'],
      ['temperature_c', 'ALTER TABLE weather_readings ADD COLUMN temperature_c REAL'],
      ['humidity_pct', 'ALTER TABLE weather_readings ADD COLUMN humidity_pct REAL'],
      ['weekly_rain_sum_mm', 'ALTER TABLE weather_readings ADD COLUMN weekly_rain_sum_mm REAL'],
      ['weekly_temp_max_c', 'ALTER TABLE weather_readings ADD COLUMN weekly_temp_max_c REAL'],
      ['weekly_temp_min_c', 'ALTER TABLE weather_readings ADD COLUMN weekly_temp_min_c REAL'],
      [
        'climate_summary',
        "ALTER TABLE weather_readings ADD COLUMN climate_summary TEXT NOT NULL DEFAULT ''",
      ],
    ];
    for (const [col, sql] of alterStatements) {
      if (!colNames.has(col)) {
        this.db.exec(sql);
      }
    }
  }

  close(): void {
    this.db.close();
  }

  // --- Suppliers ---
  listSuppliers(): Supplier[] {
    const rows = this.db.prepare('SELECT * FROM suppliers ORDER BY created_at ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      lat: Number(r.lat),
      lng: Number(r.lng),
      water: Number(r.water),
      food: Number(r.food),
      medicine: Number(r.medicine),
      blankets: Number(r.blankets),
      isSample: Boolean(r.is_sample),
      createdAt: String(r.created_at),
    }));
  }

  getSupplier(id: string): Supplier | undefined {
    return this.listSuppliers().find((s) => s.id === id);
  }

  insertSupplier(s: Supplier): void {
    this.db
      .prepare(
        `INSERT INTO suppliers (id, name, lat, lng, water, food, medicine, blankets, is_sample, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.id,
        s.name,
        s.lat,
        s.lng,
        s.water,
        s.food,
        s.medicine,
        s.blankets,
        s.isSample ? 1 : 0,
        s.createdAt,
      );
  }

  updateSupplierStock(
    id: string,
    stock: { water: number; food: number; medicine: number; blankets: number },
  ): void {
    this.db
      .prepare(
        'UPDATE suppliers SET water = ?, food = ?, medicine = ?, blankets = ? WHERE id = ?',
      )
      .run(stock.water, stock.food, stock.medicine, stock.blankets, id);
  }

  deductSupplierStock(id: string, item: Supplier['water'] extends number ? 'water' | 'food' | 'medicine' | 'blankets' : never, qty: number): void {
    const col = item;
    this.db
      .prepare(`UPDATE suppliers SET ${col} = MAX(0, ${col} - ?) WHERE id = ?`)
      .run(qty, id);
  }

  deleteSupplier(id: string): void {
    this.db.prepare('DELETE FROM suppliers WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM weather_readings WHERE location_key = ?').run(`supplier:${id}`);
  }

  // --- Camps ---
  listCamps(): Camp[] {
    const rows = this.db.prepare('SELECT * FROM camps ORDER BY created_at ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      lat: Number(r.lat),
      lng: Number(r.lng),
      population: Number(r.population),
      isSample: Boolean(r.is_sample),
      createdAt: String(r.created_at),
    }));
  }

  getCamp(id: string): Camp | undefined {
    return this.listCamps().find((c) => c.id === id);
  }

  insertCamp(c: Camp): void {
    this.db
      .prepare(
        `INSERT INTO camps (id, name, lat, lng, population, is_sample, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(c.id, c.name, c.lat, c.lng, c.population, c.isSample ? 1 : 0, c.createdAt);
  }

  deleteCamp(id: string): void {
    this.db.prepare('DELETE FROM camps WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM weather_readings WHERE location_key = ?').run(`camp:${id}`);
  }

  // --- Vehicles ---
  listVehicles(): Vehicle[] {
    const rows = this.db.prepare('SELECT * FROM vehicles ORDER BY created_at ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      lat: Number(r.lat),
      lng: Number(r.lng),
      capacity: Number(r.capacity),
      status: String(r.status) as Vehicle['status'],
      lastManualUpdateAt: r.last_manual_update_at ? String(r.last_manual_update_at) : null,
      isSample: Boolean(r.is_sample),
      createdAt: String(r.created_at),
    }));
  }

  getVehicle(id: string): Vehicle | undefined {
    return this.listVehicles().find((v) => v.id === id);
  }

  insertVehicle(v: Vehicle): void {
    this.db
      .prepare(
        `INSERT INTO vehicles (id, name, lat, lng, capacity, status, last_manual_update_at, is_sample, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        v.id,
        v.name,
        v.lat,
        v.lng,
        v.capacity,
        v.status,
        v.lastManualUpdateAt,
        v.isSample ? 1 : 0,
        v.createdAt,
      );
  }

  updateVehiclePosition(id: string, lat: number, lng: number, updatedAt: string | null): void {
    this.db
      .prepare('UPDATE vehicles SET lat = ?, lng = ?, last_manual_update_at = ? WHERE id = ?')
      .run(lat, lng, updatedAt, id);
  }

  updateVehicleStatus(id: string, status: Vehicle['status']): void {
    this.db.prepare('UPDATE vehicles SET status = ? WHERE id = ?').run(status, id);
  }

  deleteVehicle(id: string): void {
    this.db.prepare('DELETE FROM vehicles WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM weather_readings WHERE location_key = ?').run(`vehicle:${id}`);
  }

  // --- Hazards ---
  listHazards(): Hazard[] {
    const rows = this.db.prepare('SELECT * FROM hazards ORDER BY created_at ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      lat: Number(r.lat),
      lng: Number(r.lng),
      radiusKm: Number(r.radius_km),
      active: Boolean(r.active),
      source: String(r.source) as Hazard['source'],
      isSample: Boolean(r.is_sample),
      createdAt: String(r.created_at),
    }));
  }

  getHazard(id: string): Hazard | undefined {
    return this.listHazards().find((h) => h.id === id);
  }

  insertHazard(h: Hazard): void {
    this.db
      .prepare(
        `INSERT INTO hazards (id, name, lat, lng, radius_km, active, source, is_sample, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        h.id,
        h.name,
        h.lat,
        h.lng,
        h.radiusKm,
        h.active ? 1 : 0,
        h.source,
        h.isSample ? 1 : 0,
        h.createdAt,
      );
  }

  setHazardActive(id: string, active: boolean): void {
    this.db.prepare('UPDATE hazards SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
  }

  deleteHazard(id: string): void {
    this.db.prepare('DELETE FROM hazards WHERE id = ?').run(id);
  }

  // --- Requests ---
  listRequests(): ReliefRequest[] {
    const rows = this.db.prepare('SELECT * FROM requests ORDER BY created_at ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      campId: String(r.camp_id),
      item: String(r.item) as ReliefRequest['item'],
      quantity: Number(r.quantity),
      fulfilledQty: Number(r.fulfilled_qty),
      priority: String(r.priority) as ReliefRequest['priority'],
      status: String(r.status) as ReliefRequest['status'],
      holdReason: r.hold_reason ? String(r.hold_reason) : null,
      isSample: Boolean(r.is_sample),
      createdAt: String(r.created_at),
    }));
  }

  getRequest(id: string): ReliefRequest | undefined {
    return this.listRequests().find((r) => r.id === id);
  }

  insertRequest(r: ReliefRequest): void {
    this.db
      .prepare(
        `INSERT INTO requests (id, camp_id, item, quantity, fulfilled_qty, priority, status, hold_reason, is_sample, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.id,
        r.campId,
        r.item,
        r.quantity,
        r.fulfilledQty,
        r.priority,
        r.status,
        r.holdReason,
        r.isSample ? 1 : 0,
        r.createdAt,
      );
  }

  updateRequestProgress(
    id: string,
    fields: { fulfilledQty?: number; status?: ReliefRequest['status']; holdReason?: string | null },
  ): void {
    const existing = this.getRequest(id);
    if (!existing) return;
    const fulfilledQty = fields.fulfilledQty ?? existing.fulfilledQty;
    const status = fields.status ?? existing.status;
    const holdReason = fields.holdReason !== undefined ? fields.holdReason : existing.holdReason;
    this.db
      .prepare('UPDATE requests SET fulfilled_qty = ?, status = ?, hold_reason = ? WHERE id = ?')
      .run(fulfilledQty, status, holdReason, id);
  }

  // --- Dispatch Plans ---
  listPlans(): DispatchPlan[] {
    const rows = this.db
      .prepare('SELECT * FROM dispatch_plans ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      requestId: String(r.request_id),
      vehicleId: String(r.vehicle_id),
      supplierId: String(r.supplier_id),
      item: String(r.item) as DispatchPlan['item'],
      allocatedQty: Number(r.allocated_qty),
      shortfallQty: Number(r.shortfall_qty),
      distanceKm: Number(r.distance_km),
      etaMinutes: Number(r.eta_minutes),
      detours: Number(r.detours),
      routeCoords: JSON.parse(String(r.route_coords)) as [number, number][],
      status: String(r.status) as DispatchPlan['status'],
      atRisk: Boolean(r.at_risk),
      riskReason: r.risk_reason ? String(r.risk_reason) : null,
      safetyPassed: Boolean(r.safety_passed),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  getPlan(id: string): DispatchPlan | undefined {
    return this.listPlans().find((p) => p.id === id);
  }

  insertPlan(p: DispatchPlan): void {
    this.db
      .prepare(
        `INSERT INTO dispatch_plans (
          id, request_id, vehicle_id, supplier_id, item, allocated_qty, shortfall_qty,
          distance_km, eta_minutes, detours, route_coords, status, at_risk, risk_reason,
          safety_passed, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.id,
        p.requestId,
        p.vehicleId,
        p.supplierId,
        p.item,
        p.allocatedQty,
        p.shortfallQty,
        p.distanceKm,
        p.etaMinutes,
        p.detours,
        JSON.stringify(p.routeCoords),
        p.status,
        p.atRisk ? 1 : 0,
        p.riskReason,
        p.safetyPassed ? 1 : 0,
        p.createdAt,
        p.updatedAt,
      );
  }

  updatePlan(
    id: string,
    fields: Partial<
      Pick<
        DispatchPlan,
        | 'status'
        | 'atRisk'
        | 'riskReason'
        | 'safetyPassed'
        | 'distanceKm'
        | 'etaMinutes'
        | 'detours'
        | 'routeCoords'
        | 'updatedAt'
      >
    >,
  ): void {
    const existing = this.getPlan(id);
    if (!existing) return;
    this.db
      .prepare(
        `UPDATE dispatch_plans SET
          status = ?, at_risk = ?, risk_reason = ?, safety_passed = ?,
          distance_km = ?, eta_minutes = ?, detours = ?, route_coords = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        fields.status ?? existing.status,
        (fields.atRisk ?? existing.atRisk) ? 1 : 0,
        fields.riskReason !== undefined ? fields.riskReason : existing.riskReason,
        (fields.safetyPassed ?? existing.safetyPassed) ? 1 : 0,
        fields.distanceKm ?? existing.distanceKm,
        fields.etaMinutes ?? existing.etaMinutes,
        fields.detours ?? existing.detours,
        JSON.stringify(fields.routeCoords ?? existing.routeCoords),
        fields.updatedAt ?? new Date().toISOString(),
        id,
      );
  }

  deletePlan(id: string): void {
    this.db.prepare('DELETE FROM dispatch_plans WHERE id = ?').run(id);
  }

  // --- Weather Readings & Early Warnings ---
  listWeatherReadings(): WeatherReading[] {
    const rows = this.db
      .prepare('SELECT * FROM weather_readings ORDER BY entity_type ASC, entity_name ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      locationKey: String(r.location_key),
      entityType: String(r.entity_type) as WeatherReading['entityType'],
      entityId: String(r.entity_id),
      entityName: String(r.entity_name),
      lat: Number(r.lat),
      lng: Number(r.lng),
      precipitationMm: r.precipitation_mm === null ? null : Number(r.precipitation_mm),
      windSpeedKmh: r.wind_speed_kmh === null ? null : Number(r.wind_speed_kmh),
      windGustsKmh:
        r.wind_gusts_kmh === null || r.wind_gusts_kmh === undefined
          ? null
          : Number(r.wind_gusts_kmh),
      temperatureC:
        r.temperature_c === null || r.temperature_c === undefined
          ? null
          : Number(r.temperature_c),
      humidityPct:
        r.humidity_pct === null || r.humidity_pct === undefined ? null : Number(r.humidity_pct),
      weatherCode: r.weather_code === null ? null : Number(r.weather_code),
      weeklyRainSumMm:
        r.weekly_rain_sum_mm === null || r.weekly_rain_sum_mm === undefined
          ? null
          : Number(r.weekly_rain_sum_mm),
      weeklyTempMaxC:
        r.weekly_temp_max_c === null || r.weekly_temp_max_c === undefined
          ? null
          : Number(r.weekly_temp_max_c),
      weeklyTempMinC:
        r.weekly_temp_min_c === null || r.weekly_temp_min_c === undefined
          ? null
          : Number(r.weekly_temp_min_c),
      climateSummary: r.climate_summary ? String(r.climate_summary) : '',
      riskLevel: String(r.risk_level) as WeatherReading['riskLevel'],
      riskReason: String(r.risk_reason),
      fetchedAt: r.fetched_at ? String(r.fetched_at) : null,
      stale: Boolean(r.stale),
      errorMessage: r.error_message ? String(r.error_message) : null,
    }));
  }

  replaceWeatherReadings(readings: WeatherReading[]): void {
    const tx = this.db.transaction((items: WeatherReading[]) => {
      this.db.prepare('DELETE FROM weather_readings').run();
      const stmt = this.db.prepare(
        `INSERT INTO weather_readings (
          location_key, entity_type, entity_id, entity_name, lat, lng,
          precipitation_mm, wind_speed_kmh, wind_gusts_kmh, temperature_c, humidity_pct,
          weather_code, weekly_rain_sum_mm, weekly_temp_max_c, weekly_temp_min_c, climate_summary,
          risk_level, risk_reason, fetched_at, stale, error_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of items) {
        stmt.run(
          r.locationKey,
          r.entityType,
          r.entityId,
          r.entityName,
          r.lat,
          r.lng,
          r.precipitationMm,
          r.windSpeedKmh,
          r.windGustsKmh,
          r.temperatureC,
          r.humidityPct,
          r.weatherCode,
          r.weeklyRainSumMm,
          r.weeklyTempMaxC,
          r.weeklyTempMinC,
          r.climateSummary,
          r.riskLevel,
          r.riskReason,
          r.fetchedAt,
          r.stale ? 1 : 0,
          r.errorMessage,
        );
      }
    });
    tx(readings);
  }

  listEarlyWarnings(): EarlyWarningAlert[] {
    const rows = this.db
      .prepare('SELECT * FROM early_warnings ORDER BY acknowledged ASC, lead_time_hours ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      locationKey: String(r.location_key),
      entityType: String(r.entity_type) as EarlyWarningAlert['entityType'],
      entityId: String(r.entity_id),
      entityName: String(r.entity_name),
      lat: Number(r.lat),
      lng: Number(r.lng),
      hazardType: String(r.hazard_type) as EarlyWarningAlert['hazardType'],
      severity: String(r.severity) as EarlyWarningAlert['severity'],
      title: String(r.title),
      message: String(r.message),
      leadTimeHours: Number(r.lead_time_hours),
      expectedAt: String(r.expected_at),
      metricSummary: String(r.metric_summary),
      acknowledged: Boolean(r.acknowledged),
      createdAt: String(r.created_at),
    }));
  }

  replaceEarlyWarnings(alerts: EarlyWarningAlert[]): void {
    const tx = this.db.transaction((items: EarlyWarningAlert[]) => {
      this.db.prepare('DELETE FROM early_warnings').run();
      const stmt = this.db.prepare(
        `INSERT INTO early_warnings (
          id, location_key, entity_type, entity_id, entity_name, lat, lng,
          hazard_type, severity, title, message, lead_time_hours, expected_at,
          metric_summary, acknowledged, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const a of items) {
        stmt.run(
          a.id,
          a.locationKey,
          a.entityType,
          a.entityId,
          a.entityName,
          a.lat,
          a.lng,
          a.hazardType,
          a.severity,
          a.title,
          a.message,
          a.leadTimeHours,
          a.expectedAt,
          a.metricSummary,
          a.acknowledged ? 1 : 0,
          a.createdAt,
        );
      }
    });
    tx(alerts);
  }

  acknowledgeEarlyWarning(id: string): EarlyWarningAlert | undefined {
    this.db.prepare('UPDATE early_warnings SET acknowledged = 1 WHERE id = ?').run(id);
    return this.listEarlyWarnings().find((a) => a.id === id);
  }

  // --- Agent Logs (Append-only) ---
  appendLog(entry: {
    agent: AgentName;
    level: LogLevel;
    action: string;
    message: string;
    metadata?: Record<string, unknown> | null;
  }): AgentLogEntry {
    const timestamp = new Date().toISOString();
    const metaJson = entry.metadata ? JSON.stringify(entry.metadata) : null;
    const info = this.db
      .prepare(
        `INSERT INTO agent_logs (timestamp, agent, level, action, message, metadata)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(timestamp, entry.agent, entry.level, entry.action, entry.message, metaJson);

    return {
      id: Number(info.lastInsertRowid),
      timestamp,
      agent: entry.agent,
      level: entry.level,
      action: entry.action,
      message: entry.message,
      metadata: entry.metadata ?? null,
    };
  }

  listLogs(limit = 200): AgentLogEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_logs ORDER BY id DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      timestamp: String(r.timestamp),
      agent: String(r.agent) as AgentName,
      level: String(r.level) as LogLevel,
      action: String(r.action),
      message: String(r.message),
      metadata: r.metadata ? (JSON.parse(String(r.metadata)) as Record<string, unknown>) : null,
    }));
  }

  // --- Settings ---
  getSettings(): AppSettings {
    const row = this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('autonomousMode') as { value: string } | undefined;
    return {
      autonomousMode: row?.value === 'true',
    };
  }

  setAutonomousMode(enabled: boolean): void {
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run('autonomousMode', enabled ? 'true' : 'false');
  }

  clearAllDomainData(): void {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM dispatch_plans').run();
      this.db.prepare('DELETE FROM requests').run();
      this.db.prepare('DELETE FROM hazards').run();
      this.db.prepare('DELETE FROM vehicles').run();
      this.db.prepare('DELETE FROM camps').run();
      this.db.prepare('DELETE FROM suppliers').run();
      this.db.prepare('DELETE FROM weather_readings').run();
      this.db.prepare('DELETE FROM early_warnings').run();
    });
    tx();
  }

  getFullState(planningInProgress: boolean): AppState {
    const suppliers = this.listSuppliers();
    const camps = this.listCamps();
    const vehicles = this.listVehicles();
    const hazards = this.listHazards();
    const requests = this.listRequests();
    const plans = this.listPlans();
    const weather = this.listWeatherReadings();
    const alerts = this.listEarlyWarnings();
    const logs = this.listLogs(150);
    const settings = this.getSettings();
    const sampleDataActive =
      suppliers.some((s) => s.isSample) ||
      camps.some((c) => c.isSample) ||
      vehicles.some((v) => v.isSample) ||
      hazards.some((h) => h.isSample) ||
      requests.some((r) => r.isSample);

    return {
      suppliers,
      camps,
      vehicles,
      hazards,
      requests,
      plans,
      weather,
      alerts,
      logs,
      settings,
      sampleDataActive,
      planningInProgress,
    };
  }
}
