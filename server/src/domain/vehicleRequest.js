import { ValidationError, ConflictError } from './errors.js';

/** Estados de una solicitud de compra de un vehículo usado. `cerrada` y `descartada` son finales. */
export const VEHICLE_REQUEST_STATUS = Object.freeze({
  RECEIVED: 'recibida',
  CONTACTED: 'contactada',
  CLOSED: 'cerrada',
  DISCARDED: 'descartada',
});

export const VEHICLE_REQUEST_STATUSES = Object.freeze(Object.values(VEHICLE_REQUEST_STATUS));

/** Estados «abiertos»: mientras una solicitud esté en uno de ellos, el cliente no puede enviar otra por el mismo vehículo. */
export const OPEN_VEHICLE_REQUEST_STATUSES = Object.freeze([VEHICLE_REQUEST_STATUS.RECEIVED, VEHICLE_REQUEST_STATUS.CONTACTED]);

const TRANSITIONS = Object.freeze({
  [VEHICLE_REQUEST_STATUS.RECEIVED]: Object.freeze([
    VEHICLE_REQUEST_STATUS.CONTACTED, VEHICLE_REQUEST_STATUS.CLOSED, VEHICLE_REQUEST_STATUS.DISCARDED,
  ]),
  [VEHICLE_REQUEST_STATUS.CONTACTED]: Object.freeze([VEHICLE_REQUEST_STATUS.CLOSED, VEHICLE_REQUEST_STATUS.DISCARDED]),
  [VEHICLE_REQUEST_STATUS.CLOSED]: Object.freeze([]),
  [VEHICLE_REQUEST_STATUS.DISCARDED]: Object.freeze([]),
});

export const VEHICLE_REQUEST_MESSAGE_MAX_LENGTH = 300;
export const CUSTOMER_ACTOR = 'cliente';

export const isOpenVehicleRequest = (request) => OPEN_VEHICLE_REQUEST_STATUSES.includes(request.status);

/**
 * Valida el cuerpo de «Quiero comprarlo»: solo `message` (opcional, texto de hasta 300 caracteres).
 * Cualquier otro campo se rechaza con 400: el cliente no puede fijar estado, cliente, fechas ni nada interno.
 * @returns {{ message: string }} objeto nuevo; el mensaje vacío queda como cadena vacía.
 * @throws {ValidationError}
 */
export function validateVehicleRequestInput(input) {
  const body = input ?? {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('La solicitud tiene datos inválidos', ['el cuerpo debe ser un objeto']);
  }
  const errors = Object.keys(body).filter((key) => key !== 'message').map((key) => `${key} no se puede indicar`);
  let message = '';
  if (body.message !== undefined && body.message !== null) {
    if (typeof body.message !== 'string') errors.push('message debe ser texto');
    else {
      message = body.message.trim();
      if (message.length > VEHICLE_REQUEST_MESSAGE_MAX_LENGTH) {
        errors.push(`message no puede superar ${VEHICLE_REQUEST_MESSAGE_MAX_LENGTH} caracteres`);
      }
    }
  }
  if (errors.length) throw new ValidationError('La solicitud tiene datos inválidos', errors);
  return { message };
}

/** Valida el estado que fija el personal con PATCH. */
export function validateVehicleRequestStatus(status) {
  if (!VEHICLE_REQUEST_STATUSES.includes(status)) {
    throw new ValidationError('El estado no es válido', [`status debe ser uno de: ${VEHICLE_REQUEST_STATUSES.join(', ')}`]);
  }
  return status;
}

export const canTransitionVehicleRequest = (from, to) => TRANSITIONS[from]?.includes(to) ?? false;

/** Cambia el estado (objeto nuevo) y anota el historial. @throws {ConflictError} si la transición no está permitida. */
export function withVehicleRequestStatus(request, status, { at, actor }) {
  if (!canTransitionVehicleRequest(request.status, status)) {
    throw new ConflictError(`No se puede pasar la solicitud de «${request.status}» a «${status}»`);
  }
  return { ...request, status, updatedAt: at, history: [...request.history, { status, at, actor }] };
}

/** Registro nuevo. Guarda una copia de los datos del vehículo: la solicitud se entiende aunque luego se edite o borre. */
export function newVehicleRequestRecord({ vehicle, customerId, message }, { at }) {
  return {
    sku: vehicle.sku,
    vehicle: { brand: vehicle.brand, model: vehicle.model, year: vehicle.year },
    customerId,
    message,
    status: VEHICLE_REQUEST_STATUS.RECEIVED,
    createdAt: at,
    updatedAt: at,
    history: [{ status: VEHICLE_REQUEST_STATUS.RECEIVED, at, actor: CUSTOMER_ACTOR }],
  };
}

/** Vista del cliente: solo lo suyo y su estado. Sin historial ni datos internos. */
export const toCustomerVehicleRequestView = ({ id, sku, vehicle, message, status, createdAt, updatedAt }) => ({
  id, sku, vehicle: { ...vehicle }, message, status, createdAt, updatedAt,
});

const MISSING_CUSTOMER = Object.freeze({ id: null, name: 'Cuenta no disponible', email: '', phone: '' });

/** Vista del personal: la solicitud con el nombre, el correo y el teléfono del cliente y su historial. */
export function toStaffVehicleRequestView(request, customer) {
  const { id, name, email, phone } = customer ?? { ...MISSING_CUSTOMER, id: request.customerId };
  return {
    ...toCustomerVehicleRequestView(request),
    history: request.history.map((entry) => ({ ...entry })),
    customer: { id, name, email, phone },
  };
}

/** Filtro de lectura del personal: `status` opcional. */
export function parseVehicleRequestFilters(query = {}) {
  const status = typeof query.status === 'string' ? query.status.trim() : '';
  if (status && !VEHICLE_REQUEST_STATUSES.includes(status)) {
    throw new ValidationError('Los filtros no son válidos', [`status debe ser uno de: ${VEHICLE_REQUEST_STATUSES.join(', ')}`]);
  }
  return { status };
}
