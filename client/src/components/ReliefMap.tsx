import { useEffect } from 'react';
import {
  Circle,
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import L from 'leaflet';
import type { Camp, DispatchPlan, Hazard, Supplier, Vehicle } from '@shared/schemas.js';

export type MapMode =
  | 'inspect'
  | 'add_supplier'
  | 'add_camp'
  | 'add_vehicle'
  | 'add_hazard'
  | 'move_vehicle';

function makeBadgeIcon(label: string, bg: string, border: string, shape = 'rounded-full') {
  return L.divIcon({
    className: 'custom-map-icon',
    html: `<div style="width:28px;height:28px;display:flex;align-items:center;justify-content:center;background:${bg};border:2px solid ${border};color:#fff;font-weight:700;font-size:12px;box-shadow:0 2px 6px rgba(0,0,0,0.5);border-radius:${shape === 'square' ? '6px' : '9999px'};">${label}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  });
}

const supplierIcon = makeBadgeIcon('S', '#0284c7', '#e0f2fe', 'square');
const campIcon = makeBadgeIcon('C', '#16a34a', '#dcfce7', 'rounded-full');
const vehicleIdleIcon = makeBadgeIcon('V', '#7c3aed', '#ede9fe', 'rounded-full');
const vehicleBusyIcon = makeBadgeIcon('V', '#d97706', '#fef3c7', 'rounded-full');

function MapClickHandler({
  mode,
  onMapClick,
}: {
  mode: MapMode;
  onMapClick: (lat: number, lng: number) => void;
}) {
  useMapEvents({
    click(e) {
      if (mode !== 'inspect') {
        onMapClick(Number(e.latlng.lat.toFixed(5)), Number(e.latlng.lng.toFixed(5)));
      }
    },
  });
  return null;
}

function FitRouteBounds({ routeCoords }: { routeCoords: [number, number][] | null }) {
  const map = useMap();
  useEffect(() => {
    if (routeCoords && routeCoords.length >= 2) {
      const bounds = L.latLngBounds(routeCoords.map(([lat, lng]) => [lat, lng]));
      map.fitBounds(bounds, { padding: [48, 48], maxZoom: 13 });
    }
  }, [map, routeCoords]);
  return null;
}

function FitEntitiesOnSampleLoad({
  points,
  triggerKey,
}: {
  points: [number, number][];
  triggerKey: string;
}) {
  const map = useMap();
  useEffect(() => {
    if (points.length >= 2) {
      const bounds = L.latLngBounds(points);
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 12 });
    } else if (points.length === 1) {
      map.setView(points[0], 11);
    }
  }, [map, triggerKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

interface ReliefMapProps {
  suppliers: Supplier[];
  camps: Camp[];
  vehicles: Vehicle[];
  hazards: Hazard[];
  selectedPlan: DispatchPlan | null;
  mode: MapMode;
  onMapClick: (lat: number, lng: number) => void;
  fitTriggerKey: string;
}

export function ReliefMap({
  suppliers,
  camps,
  vehicles,
  hazards,
  selectedPlan,
  mode,
  onMapClick,
  fitTriggerKey,
}: ReliefMapProps) {
  const allPoints: [number, number][] = [
    ...suppliers.map((s): [number, number] => [s.lat, s.lng]),
    ...camps.map((c): [number, number] => [c.lat, c.lng]),
    ...vehicles.map((v): [number, number] => [v.lat, v.lng]),
  ];

  const defaultCenter: [number, number] =
    allPoints.length > 0 ? allPoints[0] : [10.12, 76.33];

  return (
    <div className="relative h-full w-full">
      <MapContainer
        center={defaultCenter}
        zoom={10}
        className={`h-full w-full ${mode !== 'inspect' ? 'cursor-crosshair' : ''}`}
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <MapClickHandler mode={mode} onMapClick={onMapClick} />
        <FitRouteBounds routeCoords={selectedPlan?.routeCoords ?? null} />
        <FitEntitiesOnSampleLoad points={allPoints} triggerKey={fitTriggerKey} />

        {hazards.map((h) => (
          <Circle
            key={h.id}
            center={[h.lat, h.lng]}
            radius={h.radiusKm * 1000}
            interactive={mode === 'inspect'}
            pathOptions={{
              color: h.active ? '#ef4444' : '#64748b',
              fillColor: h.active ? '#ef4444' : '#64748b',
              fillOpacity: h.active ? 0.22 : 0.08,
              dashArray: h.active ? undefined : '6 6',
              weight: h.active ? 2 : 1,
            }}
          >
            <Popup>
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-slate-100">{h.name}</div>
                <div>Status: {h.active ? 'ACTIVE HAZARD' : 'Cleared'}</div>
                <div>Radius: {h.radiusKm} km</div>
                <div>Source: {h.source}</div>
              </div>
            </Popup>
          </Circle>
        ))}

        {selectedPlan && selectedPlan.routeCoords.length >= 2 && (
          <Polyline
            positions={selectedPlan.routeCoords}
            pathOptions={{
              color: selectedPlan.atRisk ? '#f59e0b' : '#38bdf8',
              weight: 5,
              opacity: 0.9,
              dashArray: selectedPlan.atRisk ? '8 6' : undefined,
            }}
          />
        )}

        {suppliers.map((s) => (
          <Marker
            key={s.id}
            position={[s.lat, s.lng]}
            icon={supplierIcon}
            interactive={mode === 'inspect'}
          >
            <Popup>
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-sky-300">Supplier: {s.name}</div>
                {s.isSample && (
                  <div className="inline-block rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                    SAMPLE DATA
                  </div>
                )}
                <div>Water: {s.water} | Food: {s.food}</div>
                <div>Medicine: {s.medicine} | Blankets: {s.blankets}</div>
              </div>
            </Popup>
          </Marker>
        ))}

        {camps.map((c) => (
          <Marker
            key={c.id}
            position={[c.lat, c.lng]}
            icon={campIcon}
            interactive={mode === 'inspect'}
          >
            <Popup>
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-emerald-300">Camp: {c.name}</div>
                {c.isSample && (
                  <div className="inline-block rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                    SAMPLE DATA
                  </div>
                )}
                <div>Population: {c.population}</div>
              </div>
            </Popup>
          </Marker>
        ))}

        {vehicles.map((v) => (
          <Marker
            key={v.id}
            position={[v.lat, v.lng]}
            icon={v.status === 'idle' ? vehicleIdleIcon : vehicleBusyIcon}
            interactive={mode === 'inspect'}
          >
            <Popup>
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-violet-300">Vehicle: {v.name}</div>
                <div>Status: {v.status.toUpperCase()}</div>
                <div>Capacity: {v.capacity} units</div>
                <div className="text-slate-400">Position: Manual (no live GPS)</div>
              </div>
            </Popup>
          </Marker>
        ))}
      </MapContainer>

      {/* Map legend + active click mode banner */}
      <div className="pointer-events-none absolute left-3 top-3 z-[400] flex flex-col gap-2">
        {mode !== 'inspect' && (
          <div className="pointer-events-auto rounded-lg border border-sky-500/50 bg-slate-900/95 px-3 py-2 text-xs text-sky-200 shadow-lg">
            Click anywhere on the map to place:{' '}
            <strong className="uppercase">{mode.replace('_', ' ')}</strong>
          </div>
        )}
      </div>

      <div
        aria-label="Map Legend"
        className="pointer-events-none absolute bottom-8 left-3 z-[400] hidden flex-wrap gap-2 rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1.5 text-[11px] text-slate-200 shadow sm:flex"
      >
        <span className="flex items-center gap-1">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded bg-sky-600 text-[10px] font-bold">
            S
          </span>
          Supplier
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-[10px] font-bold">
            C
          </span>
          Camp
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-violet-600 text-[10px] font-bold">
            V
          </span>
          Idle Vehicle
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-amber-600 text-[10px] font-bold">
            V
          </span>
          Busy Vehicle
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded-full border border-red-400 bg-red-500/40" />
          Active Hazard
        </span>
      </div>
    </div>
  );
}
