import { isBelowMinimum } from './part.js';

/** Tipos de evento que viajan por SSE. */
export const LIVE_EVENTS = Object.freeze({
  STOCK_CHANGED: 'stock.changed',
  PRICE_CHANGED: 'price.changed',
  CATALOG_CHANGED: 'catalog.changed',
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
