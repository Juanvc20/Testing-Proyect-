import {
  validateVehicleRequestInput, validateVehicleRequestStatus, isOpenVehicleRequest, newVehicleRequestRecord,
  withVehicleRequestStatus, toCustomerVehicleRequestView, toStaffVehicleRequestView, parseVehicleRequestFilters,
} from '../domain/vehicleRequest.js';
import { USED_VEHICLE_STATUS } from '../domain/usedVehicle.js';
import { LIVE_EVENTS, vehicleRequestChangedPayload } from '../domain/liveEvents.js';
import { ConflictError, NotFoundError } from '../domain/errors.js';
import { OrderRateLimiter } from './orderRateLimiter.js';

export const VEHICLE_REQUEST_CHANGES = Object.freeze({ CREATED: 'created', STATUS: 'status' });

const MAX_REQUESTS_PER_WINDOW = 10;
const REQUEST_WINDOW_MS = 60 * 60 * 1000;
const LIMIT_MESSAGE = 'Has enviado demasiadas solicitudes seguidas: espera un rato e inténtalo de nuevo';
const INTERNAL_CLIENT = 'interno';

/**
 * Solicitudes de compra de vehículos usados. El cliente (con sesión) pide un vehículo disponible; el personal
 * las ve con los datos de contacto y avanza el estado: recibida → contactada → cerrada (o descartada).
 */
export class VehicleRequestService {
  constructor({
    vehicleRequests, usedVehicles, customers, events, limiter, maxRequests = MAX_REQUESTS_PER_WINDOW, clock = () => new Date(),
  }) {
    this.requests = vehicleRequests;
    this.vehicles = usedVehicles;
    this.customers = customers;
    this.events = events;
    this.clock = clock;
    this.limiter = limiter ?? new OrderRateLimiter({
      maxOrders: maxRequests, windowMs: REQUEST_WINDOW_MS, clock, message: LIMIT_MESSAGE,
    });
  }

  /**
   * Crea la solicitud de `customer` (la cuenta con sesión) por el vehículo `sku`. El límite cuenta por cliente
   * una vez validado el cuerpo. 404 si el vehículo no existe o ya está vendido (el público no lo ve), 409 si está
   * reservado o si el cliente ya tiene una solicitud abierta por él.
   */
  async create(sku, input, customer) {
    const { message } = validateVehicleRequestInput(input);
    this.limiter.consume(customer?.id ?? INTERNAL_CLIENT);

    const created = await this.requests.transaction(async () => {
      const vehicle = this.vehicles.findById(sku);
      if (!vehicle || vehicle.status === USED_VEHICLE_STATUS.SOLD) throw new NotFoundError(`El vehículo ${sku} no existe`);
      if (vehicle.status !== USED_VEHICLE_STATUS.AVAILABLE) {
        throw new ConflictError(`El vehículo ${sku} está ${vehicle.status}: ya no se pueden enviar solicitudes de compra`);
      }
      const duplicate = this.requests.findAll().some((request) => request.sku === sku
        && request.customerId === customer.id && isOpenVehicleRequest(request));
      if (duplicate) throw new ConflictError('Ya enviaste una solicitud por este vehículo: el negocio te contactará pronto');
      return this.requests.create(newVehicleRequestRecord({ vehicle, customerId: customer.id, message }, { at: this.#now() }));
    });

    this.#announce(VEHICLE_REQUEST_CHANGES.CREATED, created);
    return toCustomerVehicleRequestView(created);
  }

  /** Solicitudes de una cuenta, las más recientes primero. */
  listFor(customerId) {
    return this.requests.findAll()
      .filter((request) => request.customerId === customerId)
      .sort(newestFirst)
      .map(toCustomerVehicleRequestView);
  }

  /** Para el personal: todas (filtro `status` opcional), con el contacto del cliente. */
  list(query = {}) {
    const { status } = parseVehicleRequestFilters(query);
    const customers = new Map(this.customers.findAll().map((customer) => [customer.id, customer]));
    const items = this.requests.findAll()
      .filter((request) => !status || request.status === status)
      .sort(newestFirst)
      .map((request) => toStaffVehicleRequestView(request, customers.get(request.customerId)));
    return { total: items.length, items };
  }

  async changeStatus(id, status, actor) {
    const next = validateVehicleRequestStatus(status);
    const updated = await this.requests.transaction(async () => {
      const current = this.requests.getById(id);
      const moved = withVehicleRequestStatus(current, next, { at: this.#now(), actor });
      return this.requests.update(id, { status: moved.status, updatedAt: moved.updatedAt, history: moved.history });
    });
    this.#announce(VEHICLE_REQUEST_CHANGES.STATUS, updated);
    return toStaffVehicleRequestView(updated, this.customers.findById(updated.customerId));
  }

  #now() { return this.clock().toISOString(); }

  #announce(reason, request) {
    this.events.emit(LIVE_EVENTS.VEHICLE_REQUEST_CHANGED, vehicleRequestChangedPayload({
      reason, id: request.id, status: request.status, at: this.#now(),
    }));
  }
}

const newestFirst = (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
