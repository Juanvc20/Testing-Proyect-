import { toPartView, changePrice } from '../domain/part.js';
import { validateStockChange, normalizeMovementQuery } from '../domain/stockMovement.js';
import { LIVE_EVENTS, priceChangedPayload } from '../domain/liveEvents.js';

/** Operaciones del administrador sobre stock (entradas, salidas, ajustes), precio e historial. */
export class StockService {
  constructor({ parts, movements, ledger, events, clock = () => new Date() }) {
    this.parts = parts;
    this.movements = movements;
    this.ledger = ledger;
    this.events = events;
    this.clock = clock;
  }

  /** Mueve stock a mano. Devuelve { part, movement }. */
  async adjustStock(sku, input, actor) {
    const { delta, reason, note } = validateStockChange(input);

    const change = await this.parts.transaction(async () => {
      const part = this.parts.getById(sku);
      return this.ledger.changeStock(part, { delta, reason, note, actor });
    });

    this.ledger.announce([change]);
    return { part: toPartView(change.part), movement: change.movement };
  }

  /** Cambia el precio de venta. Devuelve la pieza actualizada. */
  async changePrice(sku, price) {
    const { updated, previousPrice } = await this.parts.transaction(async () => {
      const current = this.parts.getById(sku);
      const next = changePrice(current, price);
      return { updated: await this.parts.update(sku, { price: next.price }), previousPrice: current.price };
    });

    if (updated.price !== previousPrice) {
      this.events.emit(LIVE_EVENTS.PRICE_CHANGED, priceChangedPayload({
        sku, price: updated.price, previousPrice, at: this.clock().toISOString(),
      }));
    }
    return toPartView(updated);
  }

  /** Historial, del más reciente al más antiguo. */
  listMovements(query) {
    const { sku, reason, limit } = normalizeMovementQuery(query);
    return this.movements.findAll()
      .reverse()
      .filter((m) => (!sku || m.sku === sku) && (!reason || m.reason === reason))
      .slice(0, limit);
  }
}
