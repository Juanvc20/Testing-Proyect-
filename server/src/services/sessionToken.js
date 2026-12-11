import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Caducidad de la sesión de administrador: 8 horas. */
export const SESSION_TTL_SECONDS = 8 * 60 * 60;

const MS_PER_SECOND = 1000;
const TOKEN_ID_BYTES = 8;
const TOKEN_SEPARATOR = '.';
const SIGNATURE_ALGORITHM = 'sha256';
const ENCODING = 'base64url';

/** Firma una sesión: `payload.firma`, con la firma HMAC-SHA256 del payload. */
export function signSession(secret, { email, now }) {
  if (!secret) throw new Error('Falta el secreto para firmar la sesión');
  const expiresAt = Math.floor(now / MS_PER_SECOND) + SESSION_TTL_SECONDS;
  // `jti` hace único cada token: cerrar una sesión no debe revocar otra iniciada el mismo segundo.
  const jti = randomBytes(TOKEN_ID_BYTES).toString('hex');
  const payload = Buffer.from(JSON.stringify({ email, exp: expiresAt, jti })).toString(ENCODING);
  return `${payload}${TOKEN_SEPARATOR}${sign(secret, payload)}`;
}

/** Devuelve `{ email, expiresAt, jti }` (caducidad en ms) si la firma es válida y no ha caducado; si no, `null`. */
export function readSession(secret, token, now) {
  if (typeof token !== 'string') return null;
  const [payload, signature, ...extra] = token.split(TOKEN_SEPARATOR);
  if (!payload || !signature || extra.length > 0) return null;
  if (!signaturesMatch(sign(secret, payload), signature)) return null;

  const claims = parseClaims(payload);
  if (!claims || typeof claims.email !== 'string' || typeof claims.jti !== 'string') return null;
  if (!Number.isFinite(claims.exp) || claims.exp * MS_PER_SECOND <= now) return null;
  return { email: claims.email, expiresAt: claims.exp * MS_PER_SECOND, jti: claims.jti };
}

function sign(secret, payload) {
  return createHmac(SIGNATURE_ALGORITHM, secret).update(payload).digest(ENCODING);
}

function signaturesMatch(expected, received) {
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseClaims(payload) {
  try {
    return JSON.parse(Buffer.from(payload, ENCODING).toString('utf8'));
  } catch {
    return null;
  }
}
