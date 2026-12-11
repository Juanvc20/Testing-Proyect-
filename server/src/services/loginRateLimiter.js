import { TooManyRequestsError } from '../domain/errors.js';

const MS_PER_SECOND = 1000;
export const MAX_FAILED_ATTEMPTS = 5;
export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

/** Límite de intentos fallidos de login por cliente (IP) dentro de una ventana de tiempo. */
export class LoginRateLimiter {
  #failures = new Map();

  constructor({ maxFailures = MAX_FAILED_ATTEMPTS, windowMs = ATTEMPT_WINDOW_MS, clock = () => new Date() } = {}) {
    this.maxFailures = maxFailures;
    this.windowMs = windowMs;
    this.clock = clock;
  }

  /** @throws {TooManyRequestsError} si el cliente ya agotó sus intentos. */
  assertAllowed(clientId) {
    const failures = this.#recentFailures(clientId);
    if (failures.length < this.maxFailures) return;
    const unblockAt = failures[failures.length - this.maxFailures] + this.windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((unblockAt - this.clock().getTime()) / MS_PER_SECOND));
    throw new TooManyRequestsError('Demasiados intentos fallidos: espera unos minutos e inténtalo de nuevo', retryAfterSeconds);
  }

  recordFailure(clientId) {
    this.#forgetExpired();
    this.#failures.set(clientId, [...this.#recentFailures(clientId), this.clock().getTime()]);
  }

  recordSuccess(clientId) {
    this.#failures.delete(clientId);
  }

  #recentFailures(clientId) {
    const limit = this.clock().getTime() - this.windowMs;
    return (this.#failures.get(clientId) ?? []).filter((at) => at > limit);
  }

  #forgetExpired() {
    for (const clientId of [...this.#failures.keys()]) {
      if (this.#recentFailures(clientId).length === 0) this.#failures.delete(clientId);
    }
  }
}
