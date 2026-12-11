import {
  createPart, toPartView, isBelowMinimum, stockValueAtCost, stockValueAtPrice, describePartChanges,
} from '../domain/part.js';
import { MOVEMENT_REASONS } from '../domain/stockMovement.js';
import {
  LIVE_EVENTS, CATALOG_CHANGES, priceChangedPayload, catalogChangedPayload,
} from '../domain/liveEvents.js';
import { ConflictError, ValidationError } from '../domain/errors.js';

/** Alta, edición y baja de piezas, y el resumen del almacén. Todo cambio de stock deja su movimiento. */
export class InventoryService {
  constructor({ parts, ledger, events, clock = () => new Date() }) {
    this.parts = parts;
    this.ledger = ledger;
    this.events = events;
    this.clock = clock;
  }

  async addPart(input, actor) {
    const part = createPart(input);

    const { created, movement } = await this.parts.transaction(async () => {
      if (this.parts.exists(part.sku)) throw new ConflictError(`Ya existe una pieza con SKU ${part.sku}`);
      const stored = await this.parts.create(part);
      const entry = stored.stock > 0
        ? await this.ledger.record(stored, { delta: stored.stock, reason: MOVEMENT_REASONS.CREATION, actor })
        : null;
      return { created: stored, movement: entry };
    });

    if (movement) this.ledger.announce([{ part: created, movement }]);
    this.#announceCatalog(CATALOG_CHANGES.CREATED, created.sku);
    return toPartView(created);
  }

  /**
   * Edita una pieza. Si `changes.expectedStock` viene, es el stock en el que se basó quien edita:
   * si ya cambió (venta, entrada...), se rechaza con ConflictError para no deshacer ese movimiento.
   */
  async updatePart(sku, { expectedStock, ...changes } = {}, actor) {
    if (expectedStock !== undefined && !Number.isInteger(expectedStock)) {
      throw new ValidationError('La edición tiene datos inválidos', ['expectedStock debe ser un entero']);
    }
    const { before, after, movement } = await this.parts.transaction(async () => {
      const current = this.parts.getById(sku);
      if (expectedStock !== undefined && expectedStock !== current.stock) {
        throw new ConflictError(`El stock cambió mientras editabas: ahora hay ${current.stock} y esperabas ${expectedStock}. Recarga la pieza y vuelve a intentarlo`);
      }
      // `sold` solo lo incrementan las ventas: una edición no puede reescribirlo.
      const candidate = createPart({ ...current, ...changes, sku, sold: current.sold });
      const stored = await this.parts.update(sku, candidate);
      const delta = stored.stock - current.stock;
      const entry = delta === 0
        ? null
        : await this.ledger.record(stored, { delta, reason: MOVEMENT_REASONS.ADJUSTMENT, actor });
      return { before: current, after: stored, movement: entry };
    });

    this.#announceUpdate(before, after, movement);
    return toPartView(after);
  }

  async removePart(sku, actor) {
    const { removed, movement } = await this.parts.transaction(async () => {
      const current = this.parts.getById(sku);
      await this.parts.remove(sku);
      const emptied = { ...current, stock: 0 };
      const entry = current.stock > 0
        ? await this.ledger.record(emptied, { delta: -current.stock, reason: MOVEMENT_REASONS.REMOVAL, actor })
        : null;
      return { removed: emptied, movement: entry };
    });

    if (movement) this.ledger.announce([{ part: removed, movement }]);
    this.#announceCatalog(CATALOG_CHANGES.REMOVED, sku);
  }

  summary() {
    const all = this.parts.findAll();
    const sum = (fn) => round2(all.reduce((acc, p) => acc + fn(p), 0));
    return {
      references: all.length,
      unitsInWarehouse: sum((p) => p.stock),
      unitsInTransit: sum((p) => p.inTransit),
      unitsSold: sum((p) => p.sold),
      valueAtCost: sum(stockValueAtCost),
      valueAtPrice: sum(stockValueAtPrice),
      transitValueAtCost: sum((p) => p.inTransit * p.cost),
      salesRevenue: sum((p) => p.sold * p.price),
      belowMinimum: all.filter(isBelowMinimum).length,
    };
  }

  #announceUpdate(before, after, movement) {
    const diff = describePartChanges(before, after);
    if (movement) this.ledger.announce([{ part: after, movement }]);
    if (diff.priceChanged) {
      this.events.emit(LIVE_EVENTS.PRICE_CHANGED, priceChangedPayload({
        sku: after.sku, price: after.price, previousPrice: diff.previousPrice, at: this.clock().toISOString(),
      }));
    }
    if (diff.otherDataChanged) this.#announceCatalog(CATALOG_CHANGES.UPDATED, after.sku);
  }

  #announceCatalog(reason, sku) {
    this.events.emit(LIVE_EVENTS.CATALOG_CHANGED, catalogChangedPayload({
      reason, sku, at: this.clock().toISOString(),
    }));
  }
}

function round2(n) { return Math.round(n * 100) / 100; }
