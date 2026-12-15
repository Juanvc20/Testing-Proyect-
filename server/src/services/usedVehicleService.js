import {
  createUsedVehicle, assertUsedVehicleStatus, isPubliclyVisible, toUsedVehicleView, toPublicUsedVehicleView,
  parseUsedVehicleFilters, matchesUsedVehicleFilters, PUBLIC_USED_VEHICLE_STATUSES,
} from '../domain/usedVehicle.js';
import { LIVE_EVENTS, usedVehicleChangedPayload } from '../domain/liveEvents.js';
import { NotFoundError, ValidationError } from '../domain/errors.js';

export const USED_VEHICLE_CHANGES = Object.freeze({
  CREATED: 'created',
  UPDATED: 'updated',
  STATUS: 'status',
  REMOVED: 'removed',
});

/**
 * Vehículos usados de segunda mano. Sin `admin`, solo se ven los `disponible` y `reservado`
 * (los vendidos responden como si no existieran) y sin fechas internas.
 */
export class UsedVehicleService {
  constructor({ usedVehicles, events, clock = () => new Date() }) {
    this.vehicles = usedVehicles;
    this.events = events;
    this.clock = clock;
  }

  list(query = {}, { admin = false } = {}) {
    const filters = parseUsedVehicleFilters(query);
    if (!admin && filters.status && !PUBLIC_USED_VEHICLE_STATUSES.includes(filters.status)) {
      throw new ValidationError('Los filtros no son válidos', [
        `status debe ser uno de: ${PUBLIC_USED_VEHICLE_STATUSES.join(', ')}`,
      ]);
    }
    const view = admin ? toUsedVehicleView : toPublicUsedVehicleView;
    const items = this.vehicles.findAll()
      .filter((vehicle) => (admin || isPubliclyVisible(vehicle)) && matchesUsedVehicleFilters(vehicle, filters))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.sku.localeCompare(a.sku))
      .map(view);
    return { total: items.length, items };
  }

  get(sku, { admin = false } = {}) {
    const vehicle = this.vehicles.getById(sku);
    if (admin) return toUsedVehicleView(vehicle);
    if (!isPubliclyVisible(vehicle)) throw new NotFoundError(`El vehículo ${sku} no existe`);
    return toPublicUsedVehicleView(vehicle);
  }

  async create(input) {
    const data = createUsedVehicle(input, { currentYear: this.#currentYear() });
    const now = this.#now();
    const created = await this.vehicles.create({ ...data, createdAt: now, updatedAt: now });
    this.#announce(USED_VEHICLE_CHANGES.CREATED, created.sku);
    return toUsedVehicleView(created);
  }

  /** Reemplaza los datos del vehículo (el SKU y la fecha de alta no cambian). */
  async update(sku, input) {
    const current = this.vehicles.getById(sku);
    const data = createUsedVehicle({ status: current.status, ...input }, { currentYear: this.#currentYear() });
    const updated = await this.vehicles.update(sku, { ...data, updatedAt: this.#now() });
    this.#announce(USED_VEHICLE_CHANGES.UPDATED, sku);
    return toUsedVehicleView(updated);
  }

  async changeStatus(sku, status) {
    assertUsedVehicleStatus(status);
    this.vehicles.getById(sku); // 404 si no existe
    const updated = await this.vehicles.update(sku, { status, updatedAt: this.#now() });
    this.#announce(USED_VEHICLE_CHANGES.STATUS, sku);
    return toUsedVehicleView(updated);
  }

  async remove(sku) {
    await this.vehicles.remove(sku);
    this.#announce(USED_VEHICLE_CHANGES.REMOVED, sku);
  }

  #now() { return this.clock().toISOString(); }

  #currentYear() { return this.clock().getFullYear(); }

  #announce(reason, sku) {
    this.events.emit(LIVE_EVENTS.USED_VEHICLE_CHANGED, usedVehicleChangedPayload({ reason, sku, at: this.#now() }));
  }
}
