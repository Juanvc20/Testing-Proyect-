import {
  validateOrderInput, orderTotal, newOrderState, normalizeOrder, toOrderReceipt, assertTransition,
  withStatus, validatePayment, toCustomerOrderView, validateManualStatus, parseOrderFilters, matchesOrderFilters, ORDER_STATUSES,
} from '../domain/order.js';
import { MOVEMENT_REASONS, SALE_ACTOR } from '../domain/stockMovement.js';
import { LIVE_EVENTS, orderChangedPayload } from '../domain/liveEvents.js';
import { ConflictError, NotFoundError } from '../domain/errors.js';
import { OrderRateLimiter } from './orderRateLimiter.js';

export const ORDER_CHANGES = Object.freeze({ CREATED: 'created', PAID: 'paid', STATUS: 'status' });

const INTERNAL_CLIENT = 'interno';

/**
 * Pedidos: la tienda los crea (descuentan stock y nacen `pendiente`) y el administrador los gestiona:
 * registra el pago a mano y avanza el estado. Cancelar devuelve el stock en la misma transacción.
 */
export class OrderService {
  constructor({ parts, orders, ledger, events, limiter, clock = () => new Date() }) {
    this.parts = parts;
    this.orders = orders;
    this.ledger = ledger;
    this.events = events;
    this.clock = clock;
    this.limiter = limiter ?? new OrderRateLimiter({ clock });
  }

  list(query = {}) {
    const filters = parseOrderFilters(query);
    return this.orders.findAll()
      .map(normalizeOrder)
      .filter((order) => matchesOrderFilters(order, filters))
      .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  }

  get(id) { return this.#load(id); }

  /** Pedidos de una cuenta de cliente (más recientes primero), en la vista segura del cliente. */
  listFor(customerId) {
    return this.orders.findAll()
      .filter((order) => order.customerId === customerId)
      .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
      .map(toCustomerOrderView);
  }

  /** Un pedido de la cuenta. Si no existe o es de otro cliente responde igual (404), para no delatar que existe. */
  getFor(customerId, id) {
    const order = this.orders.findById(id);
    if (!order || order.customerId !== customerId) throw new NotFoundError(`El pedido ${id} no existe`);
    return toCustomerOrderView(order);
  }

  /**
   * Compra desde la tienda. `clientId` (IP) alimenta el límite de pedidos por hora: se cuenta una vez
   * superada la validación del cuerpo, antes de tocar el stock. Devuelve solo { id, status, total }.
   * Con `account` (cuenta de cliente con sesión) el pedido se liga a ella y el nombre y el teléfono salen de la cuenta.
   */
  async placeOrder(input, clientId = INTERNAL_CLIENT, account = null) {
    const { lines, ...contact } = validateOrderInput(input, { account });
    this.limiter.consume(clientId);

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
      const at = this.#now();
      const placed = await this.orders.create({
        date: at,
        ...contact,
        lines: orderLines,
        total: orderTotal(orderLines),
        ...newOrderState({ at }),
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
    this.#announce(ORDER_CHANGES.CREATED, order);
    return toOrderReceipt(order);
  }

  /** Registra el pago hecho fuera del sistema: pendiente → pagado. El monto es el total del pedido. */
  async registerPayment(id, input, actor) {
    const { method, reference } = validatePayment(input);

    const updated = await this.orders.transaction(async () => {
      const current = this.#load(id);
      if (current.payment) throw new ConflictError(`El pedido ${id} ya tiene un pago registrado`);
      assertTransition(current, ORDER_STATUSES.PAID);
      const at = this.#now();
      const paid = withStatus(current, ORDER_STATUSES.PAID, { at, actor });
      const payment = { method, reference, amount: current.total, paidAt: at, actor };
      return normalizeOrder(await this.orders.update(id, { status: paid.status, history: paid.history, payment }));
    });

    this.#announce(ORDER_CHANGES.PAID, updated);
    return updated;
  }

  /** Enviado, entregado o cancelado. Cancelar devuelve el stock de cada línea al inventario. */
  async changeStatus(id, status, actor) {
    const next = validateManualStatus(status);

    const { updated, changes } = await this.orders.transaction(async () => {
      const current = this.#load(id);
      assertTransition(current, next);
      const restocked = next === ORDER_STATUSES.CANCELLED ? await this.#returnStock(current, actor) : [];
      const moved = withStatus(current, next, { at: this.#now(), actor });
      const saved = await this.orders.update(id, { status: moved.status, history: moved.history });
      return { updated: normalizeOrder(saved), changes: restocked };
    });

    this.ledger.announce(changes);
    this.#announce(ORDER_CHANGES.STATUS, updated);
    return updated;
  }

  /**
   * Una entrada por línea citando el pedido, y las vendidas de la pieza bajan lo que se había sumado
   * (el ledger nunca las deja en negativo). Una pieza que ya no existe en el catálogo se omite.
   */
  async #returnStock(order, actor) {
    const changes = [];
    for (const line of order.lines) {
      const part = this.parts.findById(line.sku);
      if (!part) continue;
      changes.push(await this.ledger.changeStock(part, {
        delta: line.quantity,
        reason: MOVEMENT_REASONS.ENTRY,
        note: `Cancelación del pedido ${order.id}`,
        actor,
        soldUnits: -line.quantity,
      }));
    }
    return changes;
  }

  #load(id) { return normalizeOrder(this.orders.getById(id)); }

  #now() { return this.clock().toISOString(); }

  #announce(reason, order) {
    this.events.emit(LIVE_EVENTS.ORDER_CHANGED, orderChangedPayload({
      reason, id: order.id, status: order.status, at: this.#now(),
    }));
  }
}
