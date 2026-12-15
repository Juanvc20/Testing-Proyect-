import { ValidationError } from './errors.js';

/** Estados de un vehículo usado. `vendido` nunca se muestra al público. */
export const USED_VEHICLE_STATUS = Object.freeze({
  AVAILABLE: 'disponible',
  RESERVED: 'reservado',
  SOLD: 'vendido',
});

export const USED_VEHICLE_STATUSES = Object.freeze(Object.values(USED_VEHICLE_STATUS));

/** Estados que un visitante sin sesión puede ver. */
export const PUBLIC_USED_VEHICLE_STATUSES = Object.freeze([
  USED_VEHICLE_STATUS.AVAILABLE,
  USED_VEHICLE_STATUS.RESERVED,
]);

export const USED_VEHICLE_LIMITS = Object.freeze({
  MIN_YEAR: 1950,
  /** Se permite el año del modelo siguiente (los concesionarios venden el modelo del año próximo). */
  MAX_YEAR_AHEAD: 1,
  BRAND_MAX_LENGTH: 40,
  MODEL_MAX_LENGTH: 60,
  DESCRIPTION_MAX_LENGTH: 1000,
});

const CENTS = 100;

/**
 * Normaliza y valida un vehículo usado. Devuelve un objeto nuevo; nunca modifica la entrada.
 * No asigna `sku`, `createdAt` ni `updatedAt`: eso lo hace el servicio.
 * @param {object} input Cuerpo recibido (marca, modelo, año, millaje, precio, descripción, estado).
 * @param {{ currentYear: number }} context Año actual, para el límite superior del año.
 * @throws {ValidationError} con la lista de campos inválidos.
 */
export function createUsedVehicle(input, { currentYear }) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('El vehículo tiene datos inválidos', ['el cuerpo debe ser un objeto']);
  }
  if (!Number.isInteger(currentYear)) throw new TypeError('currentYear debe ser un entero');

  const vehicle = {
    brand: text(input.brand),
    model: text(input.model),
    year: input.year,
    mileage: input.mileage,
    price: typeof input.price === 'number' ? Math.round(input.price * CENTS) / CENTS : input.price,
    description: text(input.description),
    status: input.status === undefined ? USED_VEHICLE_STATUS.AVAILABLE : input.status,
  };

  const errors = validate(vehicle, currentYear);
  if (errors.length) throw new ValidationError('El vehículo tiene datos inválidos', errors);
  return vehicle;
}

/** Valida un estado suelto (cambio de estado). */
export function assertUsedVehicleStatus(status) {
  if (!USED_VEHICLE_STATUSES.includes(status)) {
    throw new ValidationError('El estado no es válido', [statusMessage()]);
  }
  return status;
}

function validate(vehicle, currentYear) {
  const errors = [];
  const { MIN_YEAR, MAX_YEAR_AHEAD, BRAND_MAX_LENGTH, MODEL_MAX_LENGTH, DESCRIPTION_MAX_LENGTH } = USED_VEHICLE_LIMITS;
  const maxYear = currentYear + MAX_YEAR_AHEAD;

  validateText(errors, 'brand', vehicle.brand, BRAND_MAX_LENGTH);
  validateText(errors, 'model', vehicle.model, MODEL_MAX_LENGTH);
  validateText(errors, 'description', vehicle.description, DESCRIPTION_MAX_LENGTH);

  if (!Number.isInteger(vehicle.year) || vehicle.year < MIN_YEAR || vehicle.year > maxYear) {
    errors.push(`year debe ser un entero entre ${MIN_YEAR} y ${maxYear}`);
  }
  if (!Number.isSafeInteger(vehicle.mileage) || vehicle.mileage < 0) {
    errors.push('mileage debe ser un entero ≥ 0 (millas)');
  }
  if (typeof vehicle.price !== 'number' || !Number.isFinite(vehicle.price) || vehicle.price <= 0) {
    errors.push('price debe ser un número mayor que 0 (US$)');
  }
  if (!USED_VEHICLE_STATUSES.includes(vehicle.status)) errors.push(statusMessage());
  return errors;
}

function validateText(errors, field, value, maxLength) {
  if (!value) errors.push(`${field} es obligatorio`);
  else if (value.length > maxLength) errors.push(`${field} no puede superar ${maxLength} caracteres`);
}

const statusMessage = () => `status debe ser uno de: ${USED_VEHICLE_STATUSES.join(', ')}`;

/** Solo acepta cadenas: un número o un objeto en un campo de texto no se convierte, queda vacío (y falla). */
const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** ¿Un visitante sin sesión puede ver este vehículo? */
export const isPubliclyVisible = (vehicle) => PUBLIC_USED_VEHICLE_STATUSES.includes(vehicle.status);

/** Vista de administrador: el registro completo. */
export const toUsedVehicleView = (vehicle) => ({ ...vehicle });

/** Vista pública: solo lo que muestra la tienda. Sin fechas internas. */
export function toPublicUsedVehicleView(vehicle) {
  const { sku, brand, model, year, mileage, price, description, status } = vehicle;
  return { sku, brand, model, year, mileage, price, description, status };
}

/**
 * Filtros de listado. Valida y normaliza la consulta (`req.query`, todo cadenas).
 * @throws {ValidationError} si un número o el estado no son válidos.
 */
export function parseUsedVehicleFilters(query = {}) {
  const errors = [];
  const number = (name) => {
    const raw = query[name];
    if (raw === undefined || raw === '') return null;
    const value = Number(raw);
    if (typeof raw !== 'string' || !Number.isFinite(value)) {
      errors.push(`${name} debe ser un número`);
      return null;
    }
    return value;
  };
  const string = (name) => (typeof query[name] === 'string' ? query[name].trim() : '');

  const filters = {
    brand: string('brand'),
    q: string('q').toLowerCase(),
    status: string('status'),
    minYear: number('minYear'),
    maxYear: number('maxYear'),
    minPrice: number('minPrice'),
    maxPrice: number('maxPrice'),
  };
  if (filters.status && !USED_VEHICLE_STATUSES.includes(filters.status)) errors.push(statusMessage());
  if (errors.length) throw new ValidationError('Los filtros no son válidos', errors);
  return filters;
}

/** ¿El vehículo cumple los filtros? Los criterios vacíos no filtran. */
export function matchesUsedVehicleFilters(vehicle, filters) {
  if (filters.brand && vehicle.brand.toLowerCase() !== filters.brand.toLowerCase()) return false;
  if (filters.status && vehicle.status !== filters.status) return false;
  if (filters.minYear !== null && vehicle.year < filters.minYear) return false;
  if (filters.maxYear !== null && vehicle.year > filters.maxYear) return false;
  if (filters.minPrice !== null && vehicle.price < filters.minPrice) return false;
  if (filters.maxPrice !== null && vehicle.price > filters.maxPrice) return false;
  if (!filters.q) return true;
  const haystack = `${vehicle.sku} ${vehicle.brand} ${vehicle.model} ${vehicle.year} ${vehicle.description}`.toLowerCase();
  return haystack.includes(filters.q);
}
