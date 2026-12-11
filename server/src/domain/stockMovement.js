import { ValidationError, ConflictError } from './errors.js';

/** Motivos de un movimiento de stock. */
export const MOVEMENT_REASONS = Object.freeze({
  ENTRY: 'entrada',
  EXIT: 'salida',
  ADJUSTMENT: 'ajuste',
  CREATION: 'alta',
  REMOVAL: 'baja',
  SALE: 'venta',
});

/** Motivos que el administrador puede elegir al mover stock a mano. */
export const MANUAL_REASONS = Object.freeze([
  MOVEMENT_REASONS.ENTRY, MOVEMENT_REASONS.EXIT, MOVEMENT_REASONS.ADJUSTMENT,
]);

export const SALE_ACTOR = 'cliente';
export const MAX_NOTE_LENGTH = 200;
export const DEFAULT_MOVEMENTS_LIMIT = 100;
export const MAX_MOVEMENTS_LIMIT = 500;

const ALL_REASONS = Object.freeze(Object.values(MOVEMENT_REASONS));

/**
 * Valida la petición manual de mover stock: { delta, reason, note? }.
 * Devuelve un objeto nuevo y normalizado.
 * @throws {ValidationError}
 */
export function validateStockChange(input) {
  const { delta, reason } = input ?? {};
  const errors = [];

  if (!Number.isInteger(delta) || delta === 0) errors.push('delta debe ser un entero distinto de 0');
  if (!MANUAL_REASONS.includes(reason)) errors.push(`reason debe ser uno de: ${MANUAL_REASONS.join(', ')}`);
  if (reason === MOVEMENT_REASONS.ENTRY && delta < 0) errors.push('una entrada debe tener delta mayor que 0');
  if (reason === MOVEMENT_REASONS.EXIT && delta > 0) errors.push('una salida debe tener delta menor que 0');

  const note = normalizeNote(input?.note, errors);
  if (errors.length) throw new ValidationError('El movimiento de stock tiene datos inválidos', errors);
  return { delta, reason, note };
}

/**
 * Stock resultante de aplicar un delta. El stock nunca puede quedar negativo.
 * @throws {ConflictError}
 */
export function nextStockLevel(currentStock, delta) {
  const next = currentStock + delta;
  if (next < 0) {
    throw new ConflictError(`Stock insuficiente: hay ${currentStock} y el movimiento descuenta ${-delta}`);
  }
  return next;
}

/** Arma un movimiento (sin id: lo asigna el repositorio). */
export function createMovement({ sku, delta, stockAfter, reason, note = '', actor, at }) {
  if (!ALL_REASONS.includes(reason)) throw new ValidationError(`Motivo de movimiento desconocido: ${reason}`);
  if (!actor) throw new ValidationError('Un movimiento necesita saber quién lo hizo');
  return { sku, delta, stockAfter, reason, note, actor, at };
}

/**
 * Normaliza los filtros de GET /api/movements.
 * @throws {ValidationError}
 */
export function normalizeMovementQuery(query = {}) {
  const errors = [];
  const sku = String(query.sku ?? '').trim().toUpperCase() || null;
  const reason = String(query.reason ?? '').trim() || null;
  if (reason && !ALL_REASONS.includes(reason)) errors.push(`reason debe ser uno de: ${ALL_REASONS.join(', ')}`);

  const rawLimit = String(query.limit ?? '').trim();
  const limit = rawLimit === '' ? DEFAULT_MOVEMENTS_LIMIT : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1) errors.push('limit debe ser un entero ≥ 1');

  if (errors.length) throw new ValidationError('Los filtros de movimientos son inválidos', errors);
  return { sku, reason, limit: Math.min(limit, MAX_MOVEMENTS_LIMIT) };
}

function normalizeNote(value, errors) {
  if (value == null) return '';
  if (typeof value !== 'string') {
    errors.push('note debe ser texto');
    return '';
  }
  const note = value.trim();
  if (note.length > MAX_NOTE_LENGTH) errors.push(`note admite como máximo ${MAX_NOTE_LENGTH} caracteres`);
  return note;
}
