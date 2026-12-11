import {
  ValidationError, NotFoundError, ConflictError, UnauthorizedError,
  ForbiddenError, TooManyRequestsError, ServiceUnavailableError,
} from '../../domain/errors.js';

const STATUS_BY_ERROR = new Map([
  [ValidationError, 400],
  [UnauthorizedError, 401],
  [ForbiddenError, 403],
  [NotFoundError, 404],
  [ConflictError, 409],
  [TooManyRequestsError, 429],
  [ServiceUnavailableError, 503],
]);

/** Envuelve un handler async para que sus errores lleguen al manejador central. */
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function notFound(req, res) {
  res.status(404).json({ error: `No existe la ruta ${req.method} ${req.originalUrl}` });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'El cuerpo de la petición no es JSON válido' });
  }
  for (const [ErrorType, status] of STATUS_BY_ERROR) {
    if (err instanceof ErrorType) {
      if (err instanceof TooManyRequestsError && err.retryAfterSeconds) res.set('Retry-After', String(err.retryAfterSeconds));
      return res.status(status).json({ error: err.message, details: err.details });
    }
  }
  console.error(err);
  res.status(500).json({ error: 'Error interno del servidor' });
}
