import { isBelowMinimum, projectedStock } from './part.js';
import { ValidationError } from './errors.js';

/** Al reponer se pide hasta el doble del mínimo, para no volver a la requisa enseguida. */
export const REORDER_TARGET_FACTOR = 2;

export const PRIORITIES = Object.freeze(['Alta', 'Media', 'Baja']);
export const REQUEST_STATUS = Object.freeze({ PENDING: 'Pendiente', ORDERED: 'Pedida' });

export const REASONS = Object.freeze({
  OUT_OF_STOCK: 'Sin stock',
  BELOW_MINIMUM: 'Bajo mínimo',
  CUSTOMER_REQUEST: 'Solicitada por cliente',
});

/**
 * ¿Hay que pedir esta pieza? Solo si está bajo el mínimo y lo que viene en camino no lo cubre.
 */
export function needsRestock(part) {
  return isBelowMinimum(part) && projectedStock(part) < part.minStock;
}

export function reorderQuantity(part) {
  return Math.max(part.minStock * REORDER_TARGET_FACTOR - projectedStock(part), 0);
}

/** Línea de requisa generada a partir del inventario. */
export function restockLine(part) {
  const outOfStock = part.stock === 0;
  return {
    source: 'inventario',
    partSku: part.sku,
    name: part.name,
    fitment: part.fitment,
    reason: outOfStock ? REASONS.OUT_OF_STOCK : REASONS.BELOW_MINIMUM,
    detail: `${part.stock} en almacén, ${part.inTransit} en camino (mín. ${part.minStock})`,
    quantity: reorderQuantity(part),
    unitCost: part.cost,
    unitPrice: part.price,
    supplier: `${part.supplier} · ${part.origin}`,
    priority: outOfStock ? 'Alta' : 'Media',
    estimated: false,
  };
}

/** Línea de requisa generada a partir de un pedido de cliente (pieza fuera de catálogo). */
export function requestLine(request) {
  return {
    source: 'cliente',
    requestId: request.id,
    name: request.name,
    fitment: request.vehicle,
    reason: REASONS.CUSTOMER_REQUEST,
    detail: `${request.timesRequested} solicitud(es) · ${request.status}`,
    quantity: request.quantity,
    unitCost: request.estimatedCost,
    unitPrice: request.estimatedPrice,
    supplier: request.supplier || 'Cotizar',
    priority: request.priority,
    estimated: true,
    status: request.status,
  };
}

export function summarize(lines) {
  return lines.reduce(
    (acc, l) => ({
      purchaseTotal: round2(acc.purchaseTotal + l.quantity * l.unitCost),
      potentialSales: round2(acc.potentialSales + l.quantity * l.unitPrice),
      units: acc.units + l.quantity,
    }),
    { purchaseTotal: 0, potentialSales: 0, units: 0 },
  );
}

export function createCustomerRequest(input) {
  const request = {
    name: String(input.name ?? '').trim(),
    vehicle: String(input.vehicle ?? '').trim(),
    quantity: Number(input.quantity ?? 1),
    timesRequested: Number(input.timesRequested ?? 1),
    estimatedCost: Number(input.estimatedCost ?? 0),
    estimatedPrice: Number(input.estimatedPrice ?? 0),
    supplier: String(input.supplier ?? '').trim(),
    priority: input.priority || 'Media',
    status: REQUEST_STATUS.PENDING,
  };
  const errors = [];
  if (!request.name) errors.push('name es obligatorio');
  if (!request.vehicle) errors.push('vehicle es obligatorio');
  if (!Number.isInteger(request.quantity) || request.quantity < 1) errors.push('quantity debe ser un entero ≥ 1');
  if (!(request.estimatedCost >= 0) || !(request.estimatedPrice >= 0)) errors.push('los montos deben ser ≥ 0');
  if (!PRIORITIES.includes(request.priority)) errors.push(`prioridad desconocida: ${request.priority}`);
  if (errors.length) throw new ValidationError('El pedido de cliente tiene datos inválidos', errors);
  return request;
}

const PRIORITY_ORDER = Object.fromEntries(PRIORITIES.map((p, i) => [p, i]));
export const byPriority = (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];

function round2(n) { return Math.round(n * 100) / 100; }
