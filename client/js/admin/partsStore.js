import { marginPercent } from './formatters.js';

/**
 * Estado compartido de las piezas del panel (con costo y margen, que solo ve el administrador).
 * Las vistas se suscriben y reciben `{ kind, part, parts }` cada vez que algo cambia.
 */
export function createPartsStore() {
  let parts = new Map();
  const listeners = new Set();

  const notify = (change) => {
    for (const listener of [...listeners]) listener({ ...change, parts: list() });
  };

  const list = () => [...parts.values()];

  return {
    list,
    get: (sku) => parts.get(sku) ?? null,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Sustituye todo el catálogo (carga inicial o `catalog.changed`). */
    replaceAll(items) {
      parts = new Map(items.map((part) => [part.sku, part]));
      notify({ kind: 'reset', part: null });
    },

    /** Inserta o reemplaza una pieza que llegó completa desde la API. */
    upsert(part) {
      const isNew = !parts.has(part.sku);
      parts = new Map(parts).set(part.sku, part);
      notify({ kind: isNew ? 'added' : 'updated', part });
    },

    remove(sku) {
      const part = parts.get(sku);
      if (!part) return;
      parts = new Map([...parts].filter(([key]) => key !== sku));
      notify({ kind: 'removed', part });
    },

    /** Aplica `stock.changed`. Ignora piezas que aún no conocemos (llegará `catalog.changed`). */
    applyStockEvent(event) {
      const part = parts.get(event.sku);
      if (!part) return;
      const next = { ...part, stock: event.stock, inTransit: event.inTransit, belowMinimum: event.belowMinimum };
      parts = new Map(parts).set(event.sku, next);
      notify({ kind: 'stock', part: next });
    },

    /** Aplica `price.changed` y recalcula el margen con el costo ya conocido. */
    applyPriceEvent(event) {
      const part = parts.get(event.sku);
      if (!part) return;
      // El vendedor no recibe el costo: sin él no hay margen que recalcular.
      const next = { ...part, price: event.price, ...(part.cost === undefined ? {} : { margin: marginPercent(event.price, part.cost) }) };
      parts = new Map(parts).set(event.sku, next);
      notify({ kind: 'price', part: next });
    },
  };
}
