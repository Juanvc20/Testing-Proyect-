import { ValidationError } from './errors.js';

export const CATEGORIES = Object.freeze([
  'Frenos', 'Motor', 'Transmisión', 'Suspensión', 'Eléctrico',
  'Carrocería', 'Refrigeración', 'Interior', 'Escape', 'Llantas',
]);

export const CONDITIONS = Object.freeze(['Nuevo', 'Usado', 'Reacondicionado']);

/** Estados de inventario: una misma referencia puede estar en varios a la vez. */
export const STOCK_STATUS = Object.freeze({
  IN_WAREHOUSE: 'almacen',
  IN_TRANSIT: 'transito',
  SOLD: 'vendido',
});

/** Marca usada para piezas que sirven a cualquier vehículo (baterías, llantas). */
export const UNIVERSAL_BRAND = 'Universal';

const REQUIRED_TEXT = ['sku', 'oem', 'name', 'category', 'brand', 'condition', 'origin', 'supplier'];
const NON_NEGATIVE_INT = ['stock', 'inTransit', 'sold', 'minStock'];
const NON_NEGATIVE_MONEY = ['cost', 'price'];

/**
 * Normaliza y valida una pieza. Devuelve un objeto nuevo; nunca modifica la entrada.
 * @throws {ValidationError} con la lista de campos inválidos.
 */
export function createPart(input) {
  const part = {
    sku: text(input.sku).toUpperCase(),
    oem: text(input.oem),
    name: text(input.name),
    category: text(input.category),
    brand: text(input.brand),
    models: Array.isArray(input.models) ? input.models.map(text).filter(Boolean) : [],
    yearFrom: optionalInt(input.yearFrom),
    yearTo: optionalInt(input.yearTo),
    fitment: text(input.fitment),
    condition: text(input.condition),
    origin: text(input.origin),
    stock: toInt(input.stock),
    inTransit: toInt(input.inTransit),
    sold: toInt(input.sold),
    minStock: toInt(input.minStock),
    location: text(input.location) || '—',
    cost: toMoney(input.cost),
    price: toMoney(input.price),
    supplier: text(input.supplier),
    featured: Boolean(input.featured),
  };

  const errors = validate(part);
  if (errors.length) throw new ValidationError('La pieza tiene datos inválidos', errors);
  return part;
}

function validate(part) {
  const errors = [];
  for (const f of REQUIRED_TEXT) if (!part[f]) errors.push(`${f} es obligatorio`);
  for (const f of NON_NEGATIVE_INT) if (!Number.isInteger(part[f]) || part[f] < 0) errors.push(`${f} debe ser un entero ≥ 0`);
  for (const f of NON_NEGATIVE_MONEY) if (!Number.isFinite(part[f]) || part[f] < 0) errors.push(`${f} debe ser un monto ≥ 0`);
  if (part.category && !CATEGORIES.includes(part.category)) errors.push(`categoría desconocida: ${part.category}`);
  if (part.condition && !CONDITIONS.includes(part.condition)) errors.push(`condición desconocida: ${part.condition}`);
  if (part.price < part.cost) errors.push('el precio de venta no puede ser menor que el costo');
  if (part.yearFrom && part.yearTo && part.yearFrom > part.yearTo) errors.push('yearFrom no puede ser mayor que yearTo');
  return errors;
}

// ---- Reglas de negocio (funciones puras) ----

export const calculateMargin = (part) =>
  part.price === 0 ? 0 : Math.round(((part.price - part.cost) / part.price) * 100);

export const stockValueAtPrice = (part) => round2(part.stock * part.price);
export const stockValueAtCost = (part) => round2(part.stock * part.cost);

export const isBelowMinimum = (part) => part.stock < part.minStock;

/** Unidades disponibles o ya en camino: lo que cuenta para decidir si hay que pedir. */
export const projectedStock = (part) => part.stock + part.inTransit;

export function statusesOf(part) {
  const statuses = [];
  if (part.stock > 0) statuses.push(STOCK_STATUS.IN_WAREHOUSE);
  if (part.inTransit > 0) statuses.push(STOCK_STATUS.IN_TRANSIT);
  if (part.sold > 0) statuses.push(STOCK_STATUS.SOLD);
  return statuses;
}

/** ¿La pieza sirve para este vehículo? Los criterios vacíos no filtran. */
export function fitsVehicle(part, { brand, model, year } = {}) {
  if (part.brand === UNIVERSAL_BRAND) return true;
  if (brand && part.brand !== brand) return false;
  if (model && !part.models.includes(model)) return false;
  if (year) {
    if (part.yearFrom && year < part.yearFrom) return false;
    if (part.yearTo && year > part.yearTo) return false;
  }
  return true;
}

/** Vista pública de la pieza con los valores derivados ya calculados. */
export function toPartView(part) {
  return {
    ...part,
    margin: calculateMargin(part),
    stockValue: stockValueAtPrice(part),
    belowMinimum: isBelowMinimum(part),
    statuses: statusesOf(part),
  };
}

/** Campos internos que un visitante sin sesión nunca debe ver. */
const INTERNAL_FIELDS = Object.freeze(['cost', 'margin', 'supplier', 'location', 'minStock', 'sold', 'stockValue']);

/** Vista para visitantes: la de administrador sin los campos internos ni el estado "vendido" (revelaría `sold > 0`). */
export function toPublicPartView(part) {
  const view = toPartView(part);
  for (const field of INTERNAL_FIELDS) delete view[field];
  return { ...view, statuses: view.statuses.filter((status) => status !== STOCK_STATUS.SOLD) };
}

/**
 * Devuelve la pieza con el precio nuevo. El precio no puede ser menor que el costo.
 * @throws {ValidationError}
 */
export function changePrice(part, price) {
  if (typeof price !== 'number' || !Number.isFinite(price)) {
    throw new ValidationError('El precio no es válido', ['price debe ser un número finito']);
  }
  const rounded = round2(price);
  if (rounded < part.cost) {
    throw new ValidationError('El precio no es válido', ['el precio de venta no puede ser menor que el costo']);
  }
  return { ...part, price: rounded };
}

/** Campos que tienen su propio evento y no cuentan como "otros datos" del catálogo. */
const FIELDS_WITH_OWN_EVENT = new Set(['stock', 'price', 'sold']);

/** Compara dos versiones de una pieza y resume qué cambió. */
export function describePartChanges(before, after) {
  const otherFields = Object.keys(after).filter((field) => !FIELDS_WITH_OWN_EVENT.has(field));
  return {
    stockDelta: after.stock - before.stock,
    priceChanged: after.price !== before.price,
    previousPrice: before.price,
    otherDataChanged: otherFields.some((field) => JSON.stringify(before[field]) !== JSON.stringify(after[field])),
  };
}

// ---- utilidades locales ----
function text(v) { return v == null ? '' : String(v).trim(); }
function toInt(v) { return v === '' || v == null ? 0 : Number(v); }
function optionalInt(v) { return v === '' || v == null ? null : Number(v); }
function toMoney(v) { return round2(Number(v)); }
function round2(n) { return Math.round(n * 100) / 100; }
