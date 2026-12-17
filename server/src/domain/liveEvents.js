import { isBelowMinimum } from './part.js';

/** Tipos de evento que viajan por SSE. */
export const LIVE_EVENTS = Object.freeze({
  STOCK_CHANGED: 'stock.changed',
  PRICE_CHANGED: 'price.changed',
  CATALOG_CHANGED: 'catalog.changed',
  USED_VEHICLE_CHANGED: 'usedVehicle.changed',
  ORDER_CHANGED: 'order.changed',
  VEHICLE_REQUEST_CHANGED: 'vehicleRequest.changed',
});

export const CATALOG_CHANGES = Object.freeze({
  CREATED: 'created',
  UPDATED: 'updated',
  REMOVED: 'removed',
});

/** Cargas útiles públicas: nunca incluyen costo ni margen. */
export const stockChangedPayload = (part, movement) => ({
  sku: part.sku,
  stock: part.stock,
  inTransit: part.inTransit,
  belowMinimum: isBelowMinimum(part),
  delta: movement.delta,
  reason: movement.reason,
  at: movement.at,
});

export const priceChangedPayload = ({ sku, price, previousPrice, at }) => ({ sku, price, previousPrice, at });

export const catalogChangedPayload = ({ reason, sku, at }) => ({ reason, sku, at });

/** Etapa 2: cambio en los vehículos usados. `reason` ∈ created | updated | status | removed. Sin datos internos. */
export const usedVehicleChangedPayload = ({ reason, sku, at }) => ({ reason, sku, at });

/** Etapa 4: un pedido se creó o cambió. `reason` ∈ created | paid | status. Solo lo reciben los administradores y no lleva datos del cliente. */
export const orderChangedPayload = ({ reason, id, status, at }) => ({ reason, id, status, at });

/** Solicitudes de compra de vehículos: se creó o cambió una. `reason` ∈ created | status. Solo la reciben los administradores y no lleva datos del cliente. */
export const vehicleRequestChangedPayload = ({ reason, id, status, at }) => ({ reason, id, status, at });
