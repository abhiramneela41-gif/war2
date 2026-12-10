import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  createCampSchema,
  createHazardSchema,
  createRequestSchema,
  createSupplierSchema,
  createVehicleSchema,
  formatZodErrors,
  SUPPLY_ITEMS,
  REQUEST_PRIORITIES,
  updateSupplierStockSchema,
  updateVehiclePositionSchema,
  type Camp,
  type Supplier,
  type Vehicle,
} from '@shared/schemas.js';
import { api, ApiError } from '../api/client.js';

export type ModalState =
  | { type: 'closed' }
  | { type: 'add_supplier'; lat: number; lng: number }
  | { type: 'edit_stock'; supplier: Supplier }
  | { type: 'add_camp'; lat: number; lng: number }
  | { type: 'add_vehicle'; lat: number; lng: number }
  | { type: 'move_vehicle'; vehicle: Vehicle; lat?: number; lng?: number }
  | {
      type: 'add_hazard';
      lat: number;
      lng: number;
      defaultName?: string;
      source?: 'manual' | 'weather_suggestion';
    }
  | { type: 'add_request'; camps: Camp[] };

interface EntityModalProps {
  modal: ModalState;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export function EntityModal({ modal, onClose, onSuccess }: EntityModalProps) {
  const [name, setName] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [water, setWater] = useState('100');
  const [food, setFood] = useState('100');
  const [medicine, setMedicine] = useState('50');
  const [blankets, setBlankets] = useState('50');
  const [population, setPopulation] = useState('250');
  const [capacity, setCapacity] = useState('100');
  const [radiusKm, setRadiusKm] = useState('5');
  const [campId, setCampId] = useState('');
  const [item, setItem] = useState<(typeof SUPPLY_ITEMS)[number]>('water');
  const [quantity, setQuantity] = useState('50');
  const [priority, setPriority] = useState<(typeof REQUEST_PRIORITIES)[number]>('high');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const firstInputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);

  useEffect(() => {
    setFieldErrors({});
    setServerError(null);
    setSubmitting(false);

    if (modal.type === 'add_supplier') {
      setName('');
      setLat(String(modal.lat));
      setLng(String(modal.lng));
      setWater('100');
      setFood('100');
      setMedicine('50');
      setBlankets('50');
    } else if (modal.type === 'edit_stock') {
      setWater(String(modal.supplier.water));
      setFood(String(modal.supplier.food));
      setMedicine(String(modal.supplier.medicine));
      setBlankets(String(modal.supplier.blankets));
    } else if (modal.type === 'add_camp') {
      setName('');
      setLat(String(modal.lat));
      setLng(String(modal.lng));
      setPopulation('250');
    } else if (modal.type === 'add_vehicle') {
      setName('');
      setLat(String(modal.lat));
      setLng(String(modal.lng));
      setCapacity('100');
    } else if (modal.type === 'move_vehicle') {
      setLat(String(modal.lat ?? modal.vehicle.lat));
      setLng(String(modal.lng ?? modal.vehicle.lng));
    } else if (modal.type === 'add_hazard') {
      setName(modal.defaultName ?? '');
      setLat(String(modal.lat));
      setLng(String(modal.lng));
      setRadiusKm('5');
    } else if (modal.type === 'add_request') {
      setCampId(modal.camps[0]?.id ?? '');
      setItem('water');
      setQuantity('50');
      setPriority('high');
    }
  }, [modal]);

  useEffect(() => {
    if (modal.type === 'closed') return;
    firstInputRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modal.type, onClose]);

  if (modal.type === 'closed') return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFieldErrors({});
    setServerError(null);

    try {
      setSubmitting(true);
      if (modal.type === 'add_supplier') {
        const parsed = createSupplierSchema.safeParse({
          name,
          lat,
          lng,
          water,
          food,
          medicine,
          blankets,
        });
        if (!parsed.success) {
          setFieldErrors(formatZodErrors(parsed.error));
          return;
        }
        await api.createSupplier(parsed.data);
        onSuccess(`Added supplier "${parsed.data.name}"`);
      } else if (modal.type === 'edit_stock') {
        const parsed = updateSupplierStockSchema.safeParse({
          water,
          food,
          medicine,
          blankets,
        });
        if (!parsed.success) {
          setFieldErrors(formatZodErrors(parsed.error));
          return;
        }
        await api.updateSupplierStock(modal.supplier.id, parsed.data);
        onSuccess(`Updated stock for "${modal.supplier.name}"`);
      } else if (modal.type === 'add_camp') {
        const parsed = createCampSchema.safeParse({ name, lat, lng, population });
        if (!parsed.success) {
          setFieldErrors(formatZodErrors(parsed.error));
          return;
        }
        await api.createCamp(parsed.data);
        onSuccess(`Added relief camp "${parsed.data.name}"`);
      } else if (modal.type === 'add_vehicle') {
        const parsed = createVehicleSchema.safeParse({ name, lat, lng, capacity });
        if (!parsed.success) {
          setFieldErrors(formatZodErrors(parsed.error));
          return;
        }
        await api.createVehicle(parsed.data);
        onSuccess(`Added vehicle "${parsed.data.name}"`);
      } else if (modal.type === 'move_vehicle') {
        const parsed = updateVehiclePositionSchema.safeParse({ lat, lng });
        if (!parsed.success) {
          setFieldErrors(formatZodErrors(parsed.error));
          return;
        }
        await api.updateVehiclePosition(modal.vehicle.id, parsed.data);
        onSuccess(`Updated manual position for "${modal.vehicle.name}"`);
      } else if (modal.type === 'add_hazard') {
        const parsed = createHazardSchema.safeParse({
          name,
          lat,
          lng,
          radiusKm,
          active: true,
          source: modal.source ?? 'manual',
        });
        if (!parsed.success) {
          setFieldErrors(formatZodErrors(parsed.error));
          return;
        }
        await api.createHazard(parsed.data);
        onSuccess(`Added active hazard "${parsed.data.name}"`);
      } else if (modal.type === 'add_request') {
        const parsed = createRequestSchema.safeParse({
          campId,
          item,
          quantity,
          priority,
        });
        if (!parsed.success) {
          setFieldErrors(formatZodErrors(parsed.error));
          return;
        }
        await api.createRequest(parsed.data);
        onSuccess(`Submitted ${parsed.data.priority} request for ${parsed.data.quantity} ${parsed.data.item}`);
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.fieldErrors) setFieldErrors(err.fieldErrors);
        setServerError(err.message);
      } else {
        setServerError('Unexpected error occurred');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const titleMap: Record<Exclude<ModalState['type'], 'closed'>, string> = {
    add_supplier: 'Add Regional Supplier',
    edit_stock: `Edit Stock — ${modal.type === 'edit_stock' ? modal.supplier.name : ''}`,
    add_camp: 'Add Relief Camp',
    add_vehicle: 'Add Fleet Vehicle',
    move_vehicle: `Manual Vehicle Position — ${modal.type === 'move_vehicle' ? modal.vehicle.name : ''}`,
    add_hazard: 'Add Hazard Zone',
    add_request: 'Create Relief Supply Request',
  };

  const renderFieldError = (key: string) =>
    fieldErrors[key] ? (
      <p className="mt-1 text-xs text-rose-400" role="alert">
        {fieldErrors[key]}
      </p>
    ) : null;

  const inputClass =
    'mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/40';

  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h2 id="modal-title" className="text-base font-semibold text-slate-100">
            {titleMap[modal.type]}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3" noValidate>
          {serverError && (
            <div className="rounded-md border border-rose-500/50 bg-rose-950/50 px-3 py-2 text-xs text-rose-200" role="alert">
              {serverError}
            </div>
          )}

          {modal.type === 'move_vehicle' && (
            <div className="rounded-md border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
              Manual position update (no live GPS). Only user-entered coordinates are recorded.
            </div>
          )}

          {(modal.type === 'add_supplier' ||
            modal.type === 'add_camp' ||
            modal.type === 'add_vehicle' ||
            modal.type === 'add_hazard') && (
            <div>
              <label htmlFor="entity-name" className="block text-xs font-medium text-slate-300">
                Name
              </label>
              <input
                ref={(el) => {
                  firstInputRef.current = el;
                }}
                id="entity-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputClass}
                placeholder="Enter name"
              />
              {renderFieldError('name')}
            </div>
          )}

          {(modal.type === 'add_supplier' ||
            modal.type === 'add_camp' ||
            modal.type === 'add_vehicle' ||
            modal.type === 'move_vehicle' ||
            modal.type === 'add_hazard') && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="entity-lat" className="block text-xs font-medium text-slate-300">
                  Latitude (-90..90)
                </label>
                <input
                  ref={
                    modal.type === 'move_vehicle'
                      ? (el) => {
                          firstInputRef.current = el;
                        }
                      : undefined
                  }
                  id="entity-lat"
                  type="number"
                  step="any"
                  value={lat}
                  onChange={(e) => setLat(e.target.value)}
                  className={inputClass}
                />
                {renderFieldError('lat')}
              </div>
              <div>
                <label htmlFor="entity-lng" className="block text-xs font-medium text-slate-300">
                  Longitude (-180..180)
                </label>
                <input
                  id="entity-lng"
                  type="number"
                  step="any"
                  value={lng}
                  onChange={(e) => setLng(e.target.value)}
                  className={inputClass}
                />
                {renderFieldError('lng')}
              </div>
            </div>
          )}

          {(modal.type === 'add_supplier' || modal.type === 'edit_stock') && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="stock-water" className="block text-xs font-medium text-slate-300">
                  Water units
                </label>
                <input
                  ref={
                    modal.type === 'edit_stock'
                      ? (el) => {
                          firstInputRef.current = el;
                        }
                      : undefined
                  }
                  id="stock-water"
                  type="number"
                  value={water}
                  onChange={(e) => setWater(e.target.value)}
                  className={inputClass}
                />
                {renderFieldError('water')}
              </div>
              <div>
                <label htmlFor="stock-food" className="block text-xs font-medium text-slate-300">
                  Food units
                </label>
                <input
                  id="stock-food"
                  type="number"
                  value={food}
                  onChange={(e) => setFood(e.target.value)}
                  className={inputClass}
                />
                {renderFieldError('food')}
              </div>
              <div>
                <label htmlFor="stock-medicine" className="block text-xs font-medium text-slate-300">
                  Medicine units
                </label>
                <input
                  id="stock-medicine"
                  type="number"
                  value={medicine}
                  onChange={(e) => setMedicine(e.target.value)}
                  className={inputClass}
                />
                {renderFieldError('medicine')}
              </div>
              <div>
                <label htmlFor="stock-blankets" className="block text-xs font-medium text-slate-300">
                  Blankets units
                </label>
                <input
                  id="stock-blankets"
                  type="number"
                  value={blankets}
                  onChange={(e) => setBlankets(e.target.value)}
                  className={inputClass}
                />
                {renderFieldError('blankets')}
              </div>
            </div>
          )}

          {modal.type === 'add_camp' && (
            <div>
              <label htmlFor="camp-pop" className="block text-xs font-medium text-slate-300">
                Camp Population
              </label>
              <input
                id="camp-pop"
                type="number"
                value={population}
                onChange={(e) => setPopulation(e.target.value)}
                className={inputClass}
              />
              {renderFieldError('population')}
            </div>
          )}

          {modal.type === 'add_vehicle' && (
            <div>
              <label htmlFor="veh-cap" className="block text-xs font-medium text-slate-300">
                Vehicle Capacity (units)
              </label>
              <input
                id="veh-cap"
                type="number"
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
                className={inputClass}
              />
              {renderFieldError('capacity')}
            </div>
          )}

          {modal.type === 'add_hazard' && (
            <div>
              <label htmlFor="haz-radius" className="block text-xs font-medium text-slate-300">
                Hazard Radius (km, &gt; 0 and &le; 100)
              </label>
              <input
                id="haz-radius"
                type="number"
                step="0.5"
                value={radiusKm}
                onChange={(e) => setRadiusKm(e.target.value)}
                className={inputClass}
              />
              {renderFieldError('radiusKm')}
            </div>
          )}

          {modal.type === 'add_request' && (
            <>
              <div>
                <label htmlFor="req-camp" className="block text-xs font-medium text-slate-300">
                  Destination Relief Camp
                </label>
                <select
                  ref={(el) => {
                    firstInputRef.current = el;
                  }}
                  id="req-camp"
                  value={campId}
                  onChange={(e) => setCampId(e.target.value)}
                  className={inputClass}
                >
                  {modal.camps.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                {renderFieldError('campId')}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="req-item" className="block text-xs font-medium text-slate-300">
                    Supply Item
                  </label>
                  <select
                    id="req-item"
                    value={item}
                    onChange={(e) => setItem(e.target.value as (typeof SUPPLY_ITEMS)[number])}
                    className={inputClass}
                  >
                    {SUPPLY_ITEMS.map((i) => (
                      <option key={i} value={i}>
                        {i}
                      </option>
                    ))}
                  </select>
                  {renderFieldError('item')}
                </div>
                <div>
                  <label htmlFor="req-qty" className="block text-xs font-medium text-slate-300">
                    Quantity
                  </label>
                  <input
                    id="req-qty"
                    type="number"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    className={inputClass}
                  />
                  {renderFieldError('quantity')}
                </div>
              </div>
              <div>
                <label htmlFor="req-priority" className="block text-xs font-medium text-slate-300">
                  Priority
                </label>
                <select
                  id="req-priority"
                  value={priority}
                  onChange={(e) =>
                    setPriority(e.target.value as (typeof REQUEST_PRIORITIES)[number])
                  }
                  className={inputClass}
                >
                  {REQUEST_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p.toUpperCase()}
                    </option>
                  ))}
                </select>
                {renderFieldError('priority')}
              </div>
            </>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              {submitting ? 'Saving...' : 'Confirm & Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
