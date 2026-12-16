import { TooManyRequestsError } from '../domain/errors.js';

const MS_PER_SECOND = 1000;
export const MAX_ORDERS_PER_WINDOW = 10;
export const ORDER_WINDOW_MS = 60 * 60 * 1000;
const ORDER_LIMIT_MESSAGE = 'Has hecho demasiados pedidos seguidos: espera un rato e inténtalo de nuevo';

/**
 * Límite de pedidos públicos por cliente (IP) dentro de una ventana de tiempo, con el mismo patrón que
 * LoginRateLimiter. Evita que alguien bloquee stock con pedidos falsos. Con otro `message` y otros topes sirve para
 * cualquier cupo por hora y por IP (p. ej. el registro de cuentas). El tiempo se inyecta (tests).
 */
export class OrderRateLimiter {
  #orders = new Map();

  constructor({
    maxOrders = MAX_ORDERS_PER_WINDOW, windowMs = ORDER_WINDOW_MS, clock = () => new Date(), message = ORDER_LIMIT_MESSAGE,
  } = {}) {
    this.message = message;
    this.maxOrders = maxOrders;
    this.windowMs = windowMs;
    this.clock = clock;
  }

  /**
   * Cuenta un intento del cliente. Comprobar y anotar es un solo paso síncrono, así que dos peticiones
   * simultáneas no pueden pasar ambas con el cupo agotado.
   * @throws {TooManyRequestsError} si el cliente ya usó todo su cupo.
   */
  consume(clientId) {
    this.#forgetExpired();
    const recent = this.#recent(clientId);
    if (recent.length >= this.maxOrders) {
      const unblockAt = recent[recent.length - this.maxOrders] + this.windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((unblockAt - this.clock().getTime()) / MS_PER_SECOND));
      throw new TooManyRequestsError(this.message, retryAfterSeconds);
    }
    this.#orders.set(clientId, [...recent, this.clock().getTime()]);
  }

  #recent(clientId) {
    const limit = this.clock().getTime() - this.windowMs;
    return (this.#orders.get(clientId) ?? []).filter((at) => at > limit);
  }

  #forgetExpired() {
    for (const clientId of [...this.#orders.keys()]) {
      if (this.#recent(clientId).length === 0) this.#orders.delete(clientId);
    }
  }
}
