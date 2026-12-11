import { ForbiddenError } from '../../domain/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Defensa CSRF: una petición que modifica datos y trae `Origin` solo se acepta
 * si el host del origen coincide con el `Host` al que llegó.
 */
export function requireSameOrigin(req, res, next) {
  const origin = req.headers.origin;
  if (SAFE_METHODS.has(req.method) || origin === undefined) return next();
  if (hostOf(origin) !== req.headers.host) throw new ForbiddenError('Origen no permitido');
  return next();
}

function hostOf(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}
