import { validateOrderInput, orderTotal } from '../domain/order.js';
import { MOVEMENT_REASONS, SALE_ACTOR } from '../domain/stockMovement.js';
import { ConflictError } from '../domain/errors.js';

/** Ventas: valida el stock, lo descuenta y registra el pedido y sus movimientos en una sola transacción. */
export class OrderService {
  constructor({ parts, orders, ledger, clock = () => new Date() }) {
    this.parts = parts;
    this.orders = orders;
    this.ledger = ledger;
    this.clock = clock;
  }

  list() {
    return this.orders.findAll().sort((a, b) => b.date.localeCompare(a.date));
  }

  get(id) { return this.orders.getById(id); }

  async placeOrder(input) {
    const { customer, lines } = validateOrderInput(input);

    const { order, changes } = await this.orders.transaction(async () => {
      const priced = lines.map(({ sku, quantity }) => {
        const part = this.parts.getById(sku);
        if (part.stock < quantity) {
          throw new ConflictError(`Stock insuficiente de ${part.name}: hay ${part.stock}, se pidieron ${quantity}`);
        }
        return { part, quantity };
      });

      const orderLines = priced.map(({ part, quantity }) => ({
        sku: part.sku, name: part.name, quantity, unitPrice: part.price,
      }));
      const placed = await this.orders.create({
        date: this.clock().toISOString(),
        customer,
        lines: orderLines,
        total: orderTotal(orderLines),
      });

      const sold = [];
      for (const { part, quantity } of priced) {
        sold.push(await this.ledger.changeStock(part, {
          delta: -quantity,
          reason: MOVEMENT_REASONS.SALE,
          note: placed.id,
          actor: SALE_ACTOR,
          soldUnits: quantity,
        }));
      }
      return { order: placed, changes: sold };
    });

    this.ledger.announce(changes);
    return order;
  }
}
