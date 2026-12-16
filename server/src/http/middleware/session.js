import { UnauthorizedError } from '../../domain/errors.js';
import { SESSION_TTL_SECONDS } from '../../services/sessionToken.js';
import { LOGIN_REQUIRED_MESSAGE } from '../../services/authService.js';

export const SESSION_COOKIE_NAME = 'autocore_admin';

const COOKIE_PAIR_SEPARATOR = ';';
const COOKIE_VALUE_SEPARATOR = '=';
const FORWARDED_PROTO_HEADER = 'x-forwarded-proto';
const EXPIRED_COOKIE_DATE = 'Thu, 01 Jan 1970 00:00:00 GMT';

/** Lee la cabecera Cookie y devuelve un Map nombre → valor. */
export function parseCookies(header = '') {
  const cookies = new Map();
  for (const pair of header.split(COOKIE_PAIR_SEPARATOR)) {
    const at = pair.indexOf(COOKIE_VALUE_SEPARATOR);
    if (at < 0) continue;
    cookies.set(pair.slice(0, at).trim(), safeDecode(pair.slice(at + 1).trim()));
  }
  return cookies;
}

export function buildSessionCookie(token, { secure }) {
  return cookie(token, [`Max-Age=${SESSION_TTL_SECONDS}`], secure);
}

export function buildClearedSessionCookie({ secure }) {
  return cookie('', ['Max-Age=0', `Expires=${EXPIRED_COOKIE_DATE}`], secure);
}

/** ¿La petición llegó por HTTPS (directamente o detrás de un proxy que lo declara)? */
export function isSecureRequest(req) {
  return req.secure || req.headers[FORWARDED_PROTO_HEADER] === 'https';
}

/**
 * Middlewares de sesión basados en AuthService.
 * - `attachAdmin` deja `res.locals.admin = { id, username, email, displayName, role, builtIn }` si la cookie es válida y el usuario sigue activo (y `res.locals.sessionToken`).
 * - `requireAdmin` corta con 401 si no hay sesión.
 */
export function createSessionMiddleware(auth) {
  const attachAdmin = (req, res, next) => {
    const token = parseCookies(req.headers.cookie).get(SESSION_COOKIE_NAME);
    const session = auth.sessionOf(token);
    res.locals.admin = session?.principal ?? null;
    res.locals.sessionToken = token;
    next();
  };

  const requireAdmin = (req, res, next) => {
    if (!res.locals.admin) throw new UnauthorizedError(LOGIN_REQUIRED_MESSAGE);
    next();
  };

  return { attachAdmin, requireAdmin };
}

function cookie(value, lifetimeAttributes, secure) {
  const attributes = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/', 'HttpOnly', 'SameSite=Strict', ...lifetimeAttributes,
  ];
  if (secure) attributes.push('Secure');
  return attributes.join('; ');
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
