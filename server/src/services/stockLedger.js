import { nextStockLevel, createMovement } from '../domain/stockMovement.js';
import { LIVE_EVENTS, stockChangedPayload } from '../domain/liveEvents.js';

/**
 * Libro de stock: único punto por el que pasa todo cambio de unidades.
 * `record` y `changeStock` se llaman DENTRO de una transacción del store, para que la pieza
 * y su movimiento se guarden juntos o no se guarde nada. `announce` se llama DESPUÉS de
 * confirmar la transacción y avisa a quienes escuchan en vivo.
 */
export class StockLedger {
  constructor({ parts, movements, events, clock = () => new Date() }) {
    this.parts = parts;
    this.movements = movements;
    this.events = events;
    this.clock = clock;
  }

  /** Anota el movimiento de una pieza cuyo stock ya tiene su valor final (`partAfter`). */
  async record(partAfter, { delta, reason, note = '', actor }) {
    const movement = createMovement({
      sku: partAfter.sku,
      delta,
      stockAfter: partAfter.stock,
      reason,
      note,
      actor,
      at: this.clock().toISOString(),
    });
    return this.movements.create(movement);
  }

  /** Aplica el delta a una pieza existente y anota el movimiento. Lanza ConflictError si el stock quedaría negativo. */
  async changeStock(part, { delta, reason, note = '', actor, soldUnits = 0 }) {
    const stock = nextStockLevel(part.stock, delta);
    const updated = await this.parts.update(part.sku, { stock, sold: Math.max(0, part.sold + soldUnits) });
    const movement = await this.record(updated, { delta, reason, note, actor });
    return { part: updated, movement };
  }

  /** Emite `stock.changed` por cada cambio ya confirmado. */
  announce(changes) {
    for (const { part, movement } of changes) {
      this.events.emit(LIVE_EVENTS.STOCK_CHANGED, stockChangedPayload(part, movement));
    }
  }
}
