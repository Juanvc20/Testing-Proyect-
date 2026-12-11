import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ValidationError, UnauthorizedError, ServiceUnavailableError } from '../domain/errors.js';
import { verifyPassword, isPasswordHash } from './passwordHasher.js';
import { signSession, readSession } from './sessionToken.js';
import { LoginRateLimiter } from './loginRateLimiter.js';
import { RevocationStore } from './revocationStore.js';

const SESSION_SECRET_BYTES = 32;
const MAX_CREDENTIAL_LENGTH = 256;
const DIGEST_ALGORITHM = 'sha256';

export const INVALID_CREDENTIALS_MESSAGE = 'Credenciales incorrectas';
export const LOGIN_REQUIRED_MESSAGE = 'Inicia sesión para continuar';
export const NOT_CONFIGURED_MESSAGE = 'Administrador no configurado: ejecuta npm run admin:setup';

/** Autenticación del único administrador: contraseña con scrypt y sesión firmada. */
export class AuthService {
  /** Sesiones cerradas (por jti). Se purgan solas al caducar y, con archivo, sobreviven a un reinicio. */
  #revoked;
  #revocationListeners = new Set();

  /**
   * @param {object} options
   * @param {string} [options.adminEmail]
   * @param {string} [options.passwordHash]  Hash producido por passwordHasher.
   * @param {string} [options.sessionSecret] Si falta, se genera uno aleatorio para este proceso.
   * @param {string} [options.revokedFile]   Archivo JSON donde persisten las sesiones cerradas (jti + caducidad). Sin él, solo en memoria.
   */
  constructor({
    adminEmail, passwordHash, sessionSecret,
    limiter, clock = () => new Date(), revokedFile = null,
  } = {}) {
    this.adminEmail = normalizeEmail(adminEmail);
    this.passwordHash = passwordHash;
    // `||` a propósito: un SESSION_SECRET vacío (línea en blanco del .env) cuenta como ausente.
    this.sessionSecret = sessionSecret || randomBytes(SESSION_SECRET_BYTES).toString('hex');
    this.clock = clock;
    this.limiter = limiter ?? new LoginRateLimiter({ clock });
    this.#revoked = new RevocationStore({ filePath: revokedFile, clock });
  }

  isConfigured() {
    return Boolean(this.adminEmail) && isPasswordHash(this.passwordHash);
  }

  /**
   * Comprueba las credenciales y devuelve `{ email, token }`.
   * @param {{ email: unknown, password: unknown }} credentials
   * @param {string} clientId Identifica a quien intenta entrar (IP) para limitar intentos.
   */
  async login(credentials, clientId) {
    const { email, password } = validateCredentials(credentials);
    if (!this.isConfigured()) throw new ServiceUnavailableError(NOT_CONFIGURED_MESSAGE);
    this.limiter.assertAllowed(clientId);

    // Se verifica la contraseña aunque el correo sea otro, para no delatar cuál falló.
    const passwordMatches = await verifyPassword(password, this.passwordHash);
    if (!(this.#emailMatches(email) && passwordMatches)) {
      this.limiter.recordFailure(clientId);
      throw new UnauthorizedError(INVALID_CREDENTIALS_MESSAGE);
    }

    this.limiter.recordSuccess(clientId);
    return { email: this.adminEmail, token: signSession(this.sessionSecret, { email: this.adminEmail, now: this.clock().getTime() }) };
  }

  /** Devuelve el correo del administrador si el token es válido, vigente, no revocado y de este administrador; si no, `null`. */
  verifySession(token) {
    return this.sessionOf(token) ? this.adminEmail : null;
  }

  /** Como `verifySession`, pero devuelve `{ jti, expiresAt }` (ms) de la sesión vigente; si no, `null`. */
  sessionOf(token) {
    if (!this.isConfigured()) return null;
    const session = readSession(this.sessionSecret, token, this.clock().getTime());
    if (!session || this.#revoked.has(session.jti)) return null;
    return this.#emailMatches(session.email) ? { jti: session.jti, expiresAt: session.expiresAt } : null;
  }

  /**
   * Cierra la sesión: el token deja de valer hasta su caducidad, aunque alguien lo conserve, y la
   * revocación se guarda en disco. Idempotente. Avisa a los suscriptores (p. ej. conexiones SSE).
   */
  async logout(token) {
    const session = this.sessionOf(token);
    if (!session) return;
    const persisted = this.#revoked.add(session.jti, session.expiresAt);
    this.#notifyRevoked(session.jti);
    await persisted;
  }

  /** Llama a `listener(jti)` cada vez que se revoca una sesión. Devuelve la función para darse de baja. */
  onRevoked(listener) {
    if (typeof listener !== 'function') throw new TypeError('El oyente debe ser una función');
    this.#revocationListeners.add(listener);
    return () => this.#revocationListeners.delete(listener);
  }

  #notifyRevoked(jti) {
    for (const listener of this.#revocationListeners) {
      try {
        listener(jti);
      } catch (error) {
        console.error('Fallo al avisar de una sesión revocada:', error);
      }
    }
  }
  #emailMatches(candidate) {
    return digestsMatch(normalizeEmail(candidate), this.adminEmail);
  }
}

function validateCredentials(input) {
  const { email, password } = input ?? {};
  const valid = [email, password].every((v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_CREDENTIAL_LENGTH);
  if (!valid) throw new ValidationError('Indica correo y contraseña');
  return { email, password };
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function digestsMatch(a, b) {
  const digest = (value) => createHash(DIGEST_ALGORITHM).update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}
