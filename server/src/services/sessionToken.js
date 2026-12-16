import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Caducidad de la sesión (administrador y cliente): 8 horas. */
export const SESSION_TTL_SECONDS = 8 * 60 * 60;

const MS_PER_SECOND = 1000;
const TOKEN_ID_BYTES = 8;
const TOKEN_SEPARATOR = '.';
const SIGNATURE_ALGORITHM = 'sha256';
const ENCODING = 'base64url';

/**
 * Audiencias de la sesión (Etapa 6). Cada token se firma con una clave derivada de su audiencia y lleva `aud`:
 * un token de cliente nunca valida como sesión de administrador ni al revés, aunque se copie la cookie con otro
 * nombre o se mezclen secretos. La clave del administrador es el secreto tal cual, así que las sesiones anteriores
 * a la Etapa 6 (sin `aud`) siguen valiendo como sesiones de administrador.
 */
export const AUDIENCES = Object.freeze({ ADMIN: 'admin', CUSTOMER: 'customer' });
const AUDIENCE_LIST = Object.freeze(Object.values(AUDIENCES));
const KEY_CONTEXT = 'autocore-session-audience:';

/** Firma una sesión: `payload.firma`, con la firma HMAC-SHA256 del payload. */
export function signSession(secret, { email, now, role, uid, sv, audience = AUDIENCES.ADMIN }) {
  if (!secret) throw new Error('Falta el secreto para firmar la sesión');
  if (!AUDIENCE_LIST.includes(audience)) throw new Error(`Audiencia desconocida: ${audience}`);
  const expiresAt = Math.floor(now / MS_PER_SECOND) + SESSION_TTL_SECONDS;
  // `jti` hace único cada token: cerrar una sesión no debe revocar otra iniciada el mismo segundo.
  const jti = randomBytes(TOKEN_ID_BYTES).toString('hex');
  const claims = {
    email, exp: expiresAt, jti, aud: audience,
    ...(role === undefined ? {} : { role }),
    ...(uid === undefined ? {} : { uid, sv }),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString(ENCODING);
  return `${payload}${TOKEN_SEPARATOR}${sign(keyFor(secret, audience), payload)}`;
}

/**
 * Devuelve `{ email, expiresAt, jti, audience, role?, uid?, sv? }` (caducidad en ms) si el token es de la audiencia
 * pedida, la firma es válida y no ha caducado; si no, `null`.
 */
export function readSession(secret, token, now, audience = AUDIENCES.ADMIN) {
  if (typeof token !== 'string' || !AUDIENCE_LIST.includes(audience)) return null;
  const [payload, signature, ...extra] = token.split(TOKEN_SEPARATOR);
  if (!payload || !signature || extra.length > 0) return null;
  if (!signaturesMatch(sign(keyFor(secret, audience), payload), signature)) return null;

  const claims = parseClaims(payload);
  if (!claims || typeof claims.email !== 'string' || typeof claims.jti !== 'string') return null;
  if (!Number.isFinite(claims.exp) || claims.exp * MS_PER_SECOND <= now) return null;
  // Sin `aud` solo vale un token de administrador anterior a la Etapa 6; con `aud` debe ser el de la audiencia pedida.
  if ((claims.aud ?? AUDIENCES.ADMIN) !== audience) return null;
  const session = { email: claims.email, expiresAt: claims.exp * MS_PER_SECOND, jti: claims.jti, audience };
  // Etapa 5: rol, usuario guardado (uid) y versión de sesión (sv). Un token anterior no los trae.
  if (typeof claims.role === 'string') session.role = claims.role;
  if (typeof claims.uid === 'string') Object.assign(session, { uid: claims.uid, sv: claims.sv });
  return session;
}

/** Clave de firma de una audiencia: la del administrador es el secreto; la del cliente, una derivada de él. */
function keyFor(secret, audience) {
  if (audience === AUDIENCES.ADMIN) return secret;
  return createHmac(SIGNATURE_ALGORITHM, secret).update(`${KEY_CONTEXT}${audience}`).digest();
}

function sign(key, payload) {
  return createHmac(SIGNATURE_ALGORITHM, key).update(payload).digest(ENCODING);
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
