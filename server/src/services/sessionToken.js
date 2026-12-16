import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Caducidad de la sesión de administrador: 8 horas. */
export const SESSION_TTL_SECONDS = 8 * 60 * 60;

const MS_PER_SECOND = 1000;
const TOKEN_ID_BYTES = 8;
const TOKEN_SEPARATOR = '.';
const SIGNATURE_ALGORITHM = 'sha256';
const ENCODING = 'base64url';

/** Firma una sesión: `payload.firma`, con la firma HMAC-SHA256 del payload. */
export function signSession(secret, { email, now, role, uid, sv }) {
  if (!secret) throw new Error('Falta el secreto para firmar la sesión');
  const expiresAt = Math.floor(now / MS_PER_SECOND) + SESSION_TTL_SECONDS;
  // `jti` hace único cada token: cerrar una sesión no debe revocar otra iniciada el mismo segundo.
  const jti = randomBytes(TOKEN_ID_BYTES).toString('hex');
  const payload = Buffer.from(JSON.stringify({ email, exp: expiresAt, jti, ...(role === undefined ? {} : { role }), ...(uid === undefined ? {} : { uid, sv }) })).toString(ENCODING);
  return `${payload}${TOKEN_SEPARATOR}${sign(secret, payload)}`;
}

/** Devuelve `{ email, expiresAt, jti, role?, uid?, sv? }` (caducidad en ms) si la firma es válida y no ha caducado; si no, `null`. */
export function readSession(secret, token, now) {
  if (typeof token !== 'string') return null;
  const [payload, signature, ...extra] = token.split(TOKEN_SEPARATOR);
  if (!payload || !signature || extra.length > 0) return null;
  if (!signaturesMatch(sign(secret, payload), signature)) return null;

  const claims = parseClaims(payload);
  if (!claims || typeof claims.email !== 'string' || typeof claims.jti !== 'string') return null;
  if (!Number.isFinite(claims.exp) || claims.exp * MS_PER_SECOND <= now) return null;
  const session = { email: claims.email, expiresAt: claims.exp * MS_PER_SECOND, jti: claims.jti };
  // Etapa 5: rol, usuario guardado (uid) y versión de sesión (sv). Un token anterior no los trae.
  if (typeof claims.role === 'string') session.role = claims.role;
  if (typeof claims.uid === 'string') Object.assign(session, { uid: claims.uid, sv: claims.sv });
  return session;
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
