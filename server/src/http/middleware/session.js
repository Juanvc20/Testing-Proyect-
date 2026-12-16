import { UnauthorizedError } from '../../domain/errors.js';
import { SESSION_TTL_SECONDS } from '../../services/sessionToken.js';
import { LOGIN_REQUIRED_MESSAGE } from '../../services/authService.js';

export const SESSION_COOKIE_NAME = 'autocore_admin';
export const CUSTOMER_COOKIE_NAME = 'autocore_customer';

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

/** Cookie de la sesión de administrador. */
export function buildSessionCookie(token, { secure }) {
  return cookie(SESSION_COOKIE_NAME, token, [`Max-Age=${SESSION_TTL_SECONDS}`], secure);
}

export function buildClearedSessionCookie({ secure }) {
  return cookie(SESSION_COOKIE_NAME, '', ['Max-Age=0', `Expires=${EXPIRED_COOKIE_DATE}`], secure);
}

/** Cookie de la sesión de cliente (mismos atributos y 8 horas, con otro nombre). */
export function buildCustomerCookie(token, { secure }) {
  return cookie(CUSTOMER_COOKIE_NAME, token, [`Max-Age=${SESSION_TTL_SECONDS}`], secure);
}

export function buildClearedCustomerCookie({ secure }) {
  return cookie(CUSTOMER_COOKIE_NAME, '', ['Max-Age=0', `Expires=${EXPIRED_COOKIE_DATE}`], secure);
}

/** ¿La petición llegó por HTTPS (directamente o detrás de un proxy que lo declara)? */
export function isSecureRequest(req) {
  return req.secure || req.headers[FORWARDED_PROTO_HEADER] === 'https';
}

/**
 * Middlewares de sesión basados en AuthService. Las dos sesiones son independientes: cada cookie se verifica
 * con su propia audiencia, así que una cookie de cliente nunca produce `res.locals.admin` (ni al revés).
 * - `attachSessions` deja `res.locals.admin = { id, username, email, displayName, role, builtIn }` si la cookie de
 *   administrador es válida y el usuario sigue activo, y `res.locals.customer = { id, name, email, phone, createdAt }`
 *   si la de cliente es válida y la cuenta sigue activa (más `res.locals.sessionToken` y `res.locals.customerToken`).
 * - `requireAdmin` corta con 401 si no hay sesión de administrador.
 */
export function createSessionMiddleware(auth) {
  const attachSessions = (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const adminToken = cookies.get(SESSION_COOKIE_NAME);
    const customerToken = cookies.get(CUSTOMER_COOKIE_NAME);
    res.locals.admin = auth.sessionOf(adminToken)?.principal ?? null;
    res.locals.customer = auth.customerSessionOf(customerToken)?.customer ?? null;
    res.locals.sessionToken = adminToken;
    res.locals.customerToken = customerToken;
    next();
  };

  const requireAdmin = (req, res, next) => {
    if (!res.locals.admin) throw new UnauthorizedError(LOGIN_REQUIRED_MESSAGE);
    next();
  };

  return { attachSessions, requireAdmin };
}

function cookie(name, value, lifetimeAttributes, secure) {
  const attributes = [
    `${name}=${encodeURIComponent(value)}`,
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
