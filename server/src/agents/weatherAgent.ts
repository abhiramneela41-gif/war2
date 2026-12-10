import type {
  AlertSeverity,
  EarlyWarningAlert,
  WeatherReading,
  WeatherRiskLevel,
} from '../../../shared/schemas.js';
import type { IWeatherProvider, RawWeatherReading, WeatherCoordinate } from '../providers/types.js';
import type { AgentEventBus } from '../events/eventBus.js';

export interface WeatherClassification {
  riskLevel: WeatherRiskLevel;
  riskReason: string;
}

const THUNDERSTORM_CODES = new Set([95, 96, 99]);
const HEAVY_RAIN_STORM_CODES = new Set([63, 65, 67, 81, 82, 85, 86]);

export function classifyWeatherRisk(
  precipitationMm: number | null,
  windSpeedKmh: number | null,
  weatherCode: number | null,
): WeatherClassification {
  if (precipitationMm === null && windSpeedKmh === null && weatherCode === null) {
    return { riskLevel: 'unknown', riskReason: 'No weather telemetry available' };
  }

  const reasons: string[] = [];
  const rain = precipitationMm ?? 0;
  const wind = windSpeedKmh ?? 0;

  if (weatherCode !== null && THUNDERSTORM_CODES.has(weatherCode)) {
    reasons.push(`Thunderstorm WMO code ${weatherCode}`);
  }
  if (rain >= 10) {
    reasons.push(`Heavy rainfall (${rain.toFixed(1)} mm/h)`);
  }
  if (wind >= 60) {
    reasons.push(`Severe wind (${wind.toFixed(1)} km/h)`);
  }

  if (reasons.length > 0) {
    return { riskLevel: 'high', riskReason: reasons.join('; ') };
  }

  const elevatedReasons: string[] = [];
  if (weatherCode !== null && HEAVY_RAIN_STORM_CODES.has(weatherCode)) {
    elevatedReasons.push(`Moderate/heavy precipitation WMO code ${weatherCode}`);
  }
  if (rain >= 2.5) {
    elevatedReasons.push(`Moderate rainfall (${rain.toFixed(1)} mm/h)`);
  }
  if (wind >= 35) {
    elevatedReasons.push(`Strong wind (${wind.toFixed(1)} km/h)`);
  }

  if (elevatedReasons.length > 0) {
    return { riskLevel: 'elevated', riskReason: elevatedReasons.join('; ') };
  }

  return {
    riskLevel: 'low',
    riskReason: `Clear/mild (${rain.toFixed(1)} mm/h rain, ${wind.toFixed(1)} km/h wind)`,
  };
}

export interface WeatherTarget extends WeatherCoordinate {
  locationKey: string;
  entityType: 'supplier' | 'camp' | 'vehicle';
  entityId: string;
  entityName: string;
}

export type WeatherAssessmentResult = WeatherReading;

function computeSeverity(leadTimeHours: number, isExtreme: boolean): AlertSeverity {
  if (isExtreme || leadTimeHours <= 12) return 'critical';
  if (leadTimeHours <= 36) return 'warning';
  return 'watch';
}

export function analyzeClimateAndEarlyWarnings(
  target: WeatherTarget,
  raw: RawWeatherReading,
  nowMs = Date.now(),
): {
  weeklyRainSumMm: number | null;
  weeklyTempMaxC: number | null;
  weeklyTempMinC: number | null;
  climateSummary: string;
  alerts: EarlyWarningAlert[];
} {
  const nowIso = new Date(nowMs).toISOString();
  const daily = raw.dailyClimate ?? [];
  const weeklyRainSumMm =
    daily.length > 0
      ? Number(daily.reduce((sum, d) => sum + d.precipitationSumMm, 0).toFixed(1))
      : null;
  const weeklyTempMaxC =
    daily.length > 0 ? Number(Math.max(...daily.map((d) => d.tempMaxC)).toFixed(1)) : null;
  const weeklyTempMinC =
    daily.length > 0 ? Number(Math.min(...daily.map((d) => d.tempMinC)).toFixed(1)) : null;

  const summaryParts: string[] = [];
  if (typeof raw.temperatureC === 'number') {
    summaryParts.push(`${raw.temperatureC.toFixed(1)}°C`);
  }
  if (typeof raw.humidityPct === 'number') {
    summaryParts.push(`${Math.round(raw.humidityPct)}% RH`);
  }
  if (weeklyRainSumMm !== null) {
    summaryParts.push(`7d rain ${weeklyRainSumMm} mm`);
  }
  if (weeklyTempMinC !== null && weeklyTempMaxC !== null) {
    summaryParts.push(`7d ${weeklyTempMinC}–${weeklyTempMaxC}°C`);
  }
  const climateSummary =
    summaryParts.length > 0 ? summaryParts.join(' • ') : 'Live climate outlook unavailable';

  // Scan next 72 hours for pre-disaster early warnings
  const horizonEndMs = nowMs + 72 * 3600_000;
  const futureHours = (raw.hourlyForecast ?? [])
    .map((h) => ({ ...h, ms: Date.parse(h.timeIso) }))
    .filter((h) => Number.isFinite(h.ms) && h.ms >= nowMs - 3600_000 && h.ms <= horizonEndMs)
    .sort((a, b) => a.ms - b.ms);

  const alerts: EarlyWarningAlert[] = [];

  // 1. Flood / Heavy Deluge detection (hourly >= 10 mm/h OR 24h rolling sum >= 50 mm)
  let floodOnsetMs: number | null = null;
  let peakHourlyRain = 0;
  let max24hRain = 0;

  for (let i = 0; i < futureHours.length; i++) {
    const h = futureHours[i];
    if (h.precipitationMm > peakHourlyRain) {
      peakHourlyRain = h.precipitationMm;
    }
    if (h.precipitationMm >= 10 && floodOnsetMs === null) {
      floodOnsetMs = h.ms;
    }

    // 24h rolling accumulation starting at index i
    let sum24 = 0;
    for (let j = i; j < futureHours.length && futureHours[j].ms - h.ms < 24 * 3600_000; j++) {
      sum24 += futureHours[j].precipitationMm;
    }
    if (sum24 > max24hRain) {
      max24hRain = sum24;
    }
    if (sum24 >= 50 && floodOnsetMs === null) {
      floodOnsetMs = h.ms;
    }
  }

  if (floodOnsetMs !== null) {
    const leadTimeHours = Math.max(0, Math.round((floodOnsetMs - nowMs) / 3600_000));
    const severity = computeSeverity(
      leadTimeHours,
      peakHourlyRain >= 20 || max24hRain >= 80,
    );
    alerts.push({
      id: `alert:${target.locationKey}:flood_deluge`,
      locationKey: target.locationKey,
      entityType: target.entityType,
      entityId: target.entityId,
      entityName: target.entityName,
      lat: target.lat,
      lng: target.lng,
      hazardType: 'flood_deluge',
      severity,
      title: `Pre-Disaster Flood / Deluge Warning (${target.entityName})`,
      message: `Heavy rainfall forecast starting in ~${leadTimeHours}h (peak ${peakHourlyRain.toFixed(
        1,
      )} mm/h, ${max24hRain.toFixed(1)} mm / 24h). Pre-position relief stock or prepare detours.`,
      leadTimeHours,
      expectedAt: new Date(floodOnsetMs).toISOString(),
      metricSummary: `Peak ${peakHourlyRain.toFixed(1)} mm/h • ${max24hRain.toFixed(1)} mm/24h`,
      acknowledged: false,
      createdAt: nowIso,
    });
  }

  // 2. Thunderstorm warning (WMO 95, 96, 99)
  const stormHour = futureHours.find((h) => THUNDERSTORM_CODES.has(h.weatherCode));
  if (stormHour) {
    const leadTimeHours = Math.max(0, Math.round((stormHour.ms - nowMs) / 3600_000));
    const severity = computeSeverity(leadTimeHours, stormHour.weatherCode === 99);
    alerts.push({
      id: `alert:${target.locationKey}:thunderstorm`,
      locationKey: target.locationKey,
      entityType: target.entityType,
      entityId: target.entityId,
      entityName: target.entityName,
      lat: target.lat,
      lng: target.lng,
      hazardType: 'thunderstorm',
      severity,
      title: `Severe Thunderstorm Forecast (${target.entityName})`,
      message: `Thunderstorm activity (WMO ${stormHour.weatherCode}) expected in ~${leadTimeHours}h. Review convoy schedules and shelter readiness.`,
      leadTimeHours,
      expectedAt: new Date(stormHour.ms).toISOString(),
      metricSummary: `WMO ${stormHour.weatherCode} • Gusts ${stormHour.windGustsKmh.toFixed(0)} km/h`,
      acknowledged: false,
      createdAt: nowIso,
    });
  }

  // 3. Cyclonic / Severe Wind Gust warning (gusts >= 65 km/h or sustained >= 50 km/h)
  let windOnsetMs: number | null = null;
  let peakGust = 0;
  let peakSustained = 0;
  for (const h of futureHours) {
    if (h.windGustsKmh > peakGust) peakGust = h.windGustsKmh;
    if (h.windSpeedKmh > peakSustained) peakSustained = h.windSpeedKmh;
    if ((h.windGustsKmh >= 65 || h.windSpeedKmh >= 50) && windOnsetMs === null) {
      windOnsetMs = h.ms;
    }
  }
  if (windOnsetMs !== null) {
    const leadTimeHours = Math.max(0, Math.round((windOnsetMs - nowMs) / 3600_000));
    const severity = computeSeverity(leadTimeHours, peakGust >= 90 || peakSustained >= 70);
    alerts.push({
      id: `alert:${target.locationKey}:cyclone_wind`,
      locationKey: target.locationKey,
      entityType: target.entityType,
      entityId: target.entityId,
      entityName: target.entityName,
      lat: target.lat,
      lng: target.lng,
      hazardType: 'cyclone_wind',
      severity,
      title: `High Wind / Gale Warning (${target.entityName})`,
      message: `Severe winds forecast in ~${leadTimeHours}h (sustained ${peakSustained.toFixed(
        0,
      )} km/h, gusts ${peakGust.toFixed(0)} km/h). Secure high-profile vehicles and tents.`,
      leadTimeHours,
      expectedAt: new Date(windOnsetMs).toISOString(),
      metricSummary: `Gusts ${peakGust.toFixed(0)} km/h • Wind ${peakSustained.toFixed(0)} km/h`,
      acknowledged: false,
      createdAt: nowIso,
    });
  }

  // 4. Extreme Heat Climate Alert (daily max >= 40°C)
  const hotDay = daily.find((d) => d.tempMaxC >= 40);
  if (hotDay) {
    const hotMs = Date.parse(`${hotDay.date}T12:00:00Z`);
    const leadTimeHours = Number.isFinite(hotMs)
      ? Math.max(0, Math.round((hotMs - nowMs) / 3600_000))
      : 24;
    const severity = computeSeverity(leadTimeHours, hotDay.tempMaxC >= 44);
    alerts.push({
      id: `alert:${target.locationKey}:extreme_heat`,
      locationKey: target.locationKey,
      entityType: target.entityType,
      entityId: target.entityId,
      entityName: target.entityName,
      lat: target.lat,
      lng: target.lng,
      hazardType: 'extreme_heat',
      severity,
      title: `Extreme Heat Climate Alert (${target.entityName})`,
      message: `7-day climate outlook shows extreme heat reaching ${hotDay.tempMaxC.toFixed(
        1,
      )}°C on ${hotDay.date}. Prioritize water & cold-chain medicine dispatches.`,
      leadTimeHours,
      expectedAt: Number.isFinite(hotMs) ? new Date(hotMs).toISOString() : nowIso,
      metricSummary: `Peak ${hotDay.tempMaxC.toFixed(1)}°C`,
      acknowledged: false,
      createdAt: nowIso,
    });
  }

  return {
    weeklyRainSumMm,
    weeklyTempMaxC,
    weeklyTempMinC,
    climateSummary,
    alerts,
  };
}

export class WeatherAgent {
  constructor(
    private readonly provider: IWeatherProvider,
    private readonly eventBus: AgentEventBus,
  ) {}

  async pollLocations(
    targets: WeatherTarget[],
    previousReadings: Map<string, WeatherAssessmentResult>,
    previousAlerts: Map<string, EarlyWarningAlert> = new Map(),
  ): Promise<{
    readings: WeatherAssessmentResult[];
    alerts: EarlyWarningAlert[];
    stale: boolean;
    error?: string;
  }> {
    if (targets.length === 0) {
      this.eventBus.emit('log', {
        agent: 'WeatherAgent',
        level: 'info',
        action: 'poll_skipped',
        message: 'No suppliers, camps, or vehicles registered to monitor.',
      });
      return { readings: [], alerts: [], stale: false };
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    try {
      const raw = await this.provider.fetchCurrentWeather(
        targets.map((t) => ({ lat: t.lat, lng: t.lng })),
      );
      if (raw.length !== targets.length) {
        throw new Error(
          `Weather provider returned ${raw.length} records for ${targets.length} coordinates`,
        );
      }

      const allAlerts: EarlyWarningAlert[] = [];
      const readings: WeatherAssessmentResult[] = targets.map((t, idx) => {
        const r = raw[idx];
        const classified = classifyWeatherRisk(r.precipitationMm, r.windSpeedKmh, r.weatherCode);
        const climate = analyzeClimateAndEarlyWarnings(t, r, nowMs);

        for (const alert of climate.alerts) {
          const prev = previousAlerts.get(alert.id);
          // Preserve acknowledgement unless severity escalated
          const severityRank = { watch: 0, warning: 1, critical: 2 };
          const escalated =
            prev !== undefined && severityRank[alert.severity] > severityRank[prev.severity];
          allAlerts.push({
            ...alert,
            acknowledged: prev ? (escalated ? false : prev.acknowledged) : false,
          });
        }

        return {
          locationKey: t.locationKey,
          entityType: t.entityType,
          entityId: t.entityId,
          entityName: t.entityName,
          lat: t.lat,
          lng: t.lng,
          precipitationMm: r.precipitationMm,
          windSpeedKmh: r.windSpeedKmh,
          windGustsKmh: r.windGustsKmh ?? null,
          temperatureC: r.temperatureC ?? null,
          humidityPct: r.humidityPct ?? null,
          weatherCode: r.weatherCode,
          weeklyRainSumMm: climate.weeklyRainSumMm,
          weeklyTempMaxC: climate.weeklyTempMaxC,
          weeklyTempMinC: climate.weeklyTempMinC,
          climateSummary: climate.climateSummary,
          riskLevel: classified.riskLevel,
          riskReason: classified.riskReason,
          fetchedAt: now,
          stale: false,
          errorMessage: null,
        };
      });

      const highRisk = readings.filter((r) => r.riskLevel === 'high');
      const activeAlerts = allAlerts.filter((a) => !a.acknowledged);

      this.eventBus.emit('log', {
        agent: 'WeatherAgent',
        level: highRisk.length > 0 || activeAlerts.length > 0 ? 'warning' : 'success',
        action: 'weather_polled',
        message: `Polled live weather & 7-day climate via ${this.provider.name} for ${readings.length} site(s). ${
          highRisk.length > 0 ? `${highRisk.length} active high-risk site(s). ` : ''
        }${
          activeAlerts.length > 0
            ? `${activeAlerts.length} pre-disaster early warning alert(s) issued for the next 72h.`
            : 'No pre-disaster alerts in the next 72h.'
        }`,
        metadata: {
          highRiskLocations: highRisk.map((h) => ({
            entityName: h.entityName,
            riskReason: h.riskReason,
          })),
          earlyWarnings: activeAlerts.map((a) => ({
            title: a.title,
            severity: a.severity,
            leadTimeHours: a.leadTimeHours,
          })),
        },
      });

      for (const alert of activeAlerts.slice(0, 5)) {
        this.eventBus.emit('log', {
          agent: 'WeatherAgent',
          level: alert.severity === 'critical' ? 'error' : 'warning',
          action: 'early_warning_issued',
          message: `EARLY WARNING [${alert.severity.toUpperCase()} • in ~${alert.leadTimeHours}h] ${alert.title}: ${alert.metricSummary}`,
        });
      }

      this.eventBus.emit('weather:updated', { count: readings.length, stale: false });
      return { readings, alerts: allAlerts, stale: false };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const readings: WeatherAssessmentResult[] = targets.map((t) => {
        const prev = previousReadings.get(t.locationKey);
        if (prev && prev.fetchedAt) {
          return {
            ...prev,
            entityName: t.entityName,
            lat: t.lat,
            lng: t.lng,
            stale: true,
            errorMessage: `Live refresh failed (${message}); showing cached reading from ${prev.fetchedAt}`,
          };
        }
        return {
          locationKey: t.locationKey,
          entityType: t.entityType,
          entityId: t.entityId,
          entityName: t.entityName,
          lat: t.lat,
          lng: t.lng,
          precipitationMm: null,
          windSpeedKmh: null,
          windGustsKmh: null,
          temperatureC: null,
          humidityPct: null,
          weatherCode: null,
          weeklyRainSumMm: null,
          weeklyTempMaxC: null,
          weeklyTempMinC: null,
          climateSummary: 'Climate telemetry unavailable',
          riskLevel: 'unknown',
          riskReason: 'Weather unavailable',
          fetchedAt: null,
          stale: true,
          errorMessage: `Weather fetch failed: ${message}`,
        };
      });

      this.eventBus.emit('log', {
        agent: 'WeatherAgent',
        level: 'error',
        action: 'weather_poll_failed',
        message: `Weather & climate refresh failed (${message}). Retained last known readings marked as stale.`,
      });
      this.eventBus.emit('weather:updated', { count: readings.length, stale: true });
      return {
        readings,
        alerts: Array.from(previousAlerts.values()),
        stale: true,
        error: message,
      };
    }
  }
}
