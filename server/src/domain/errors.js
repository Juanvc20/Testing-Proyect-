export class DomainError extends Error {
  constructor(message, details) {
    super(message);
    this.name = this.constructor.name;
    this.details = details;
  }
}

/** Datos de entrada que no cumplen una regla de negocio. */
export class ValidationError extends DomainError {}

/** El recurso pedido no existe. */
export class NotFoundError extends DomainError {}

/** La operación choca con el estado actual (p. ej. stock insuficiente). */
export class ConflictError extends DomainError {}

/** Falta una sesión válida de administrador. */
export class UnauthorizedError extends DomainError {}

/** La petición viene de un origen que no se acepta. */
export class ForbiddenError extends DomainError {}

/** Demasiados intentos en poco tiempo. */
export class TooManyRequestsError extends DomainError {
  /** @param {number} [retryAfterSeconds] Segundos que debe esperar el cliente. */
  constructor(message, retryAfterSeconds) {
    super(message);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** El servicio no está listo (p. ej. administrador sin configurar). */
export class ServiceUnavailableError extends DomainError {}
