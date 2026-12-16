import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ValidationError, UnauthorizedError, ServiceUnavailableError, ForbiddenError } from '../domain/errors.js';
import { ROLES } from '../domain/roles.js';
import { normalizeUsername, passwordErrors } from '../domain/user.js';
import { normalizeEmail as normalizeCustomerEmail, toCustomerProfile } from '../domain/customer.js';
import { hashPassword, verifyPassword, isPasswordHash } from './passwordHasher.js';
import { signSession, readSession, AUDIENCES } from './sessionToken.js';
import { LoginRateLimiter } from './loginRateLimiter.js';
import { RevocationStore } from './revocationStore.js';

const SESSION_SECRET_BYTES = 32;
const MAX_CREDENTIAL_LENGTH = 256;
const DIGEST_ALGORITHM = 'sha256';
const DECOY_PASSWORD_BYTES = 16;
const OWNER_DISPLAY_NAME = 'Dueño';

/**
 * Hash señuelo con el mismo coste que los reales: si el usuario no existe (o está inactivo) se verifica
 * contra él, para que el login tarde lo mismo y no delate qué usuarios existen.
 */
const DECOY_HASH = await hashPassword(randomBytes(DECOY_PASSWORD_BYTES).toString('hex'));

export const INVALID_CREDENTIALS_MESSAGE = 'Credenciales incorrectas';
export const LOGIN_REQUIRED_MESSAGE = 'Inicia sesión para continuar';
export const BUILT_IN_PASSWORD_MESSAGE = 'El Dueño integrado cambia su contraseña con npm run admin:setup en el servidor';
export const AUTH_KINDS = Object.freeze({ ADMIN: 'admin', CUSTOMER: 'customer' });
export const NOT_CONFIGURED_MESSAGE = 'Administrador no configurado: ejecuta npm run admin:setup';

/**
 * Autenticación: el Dueño integrado (ADMIN_EMAIL / ADMIN_PASSWORD_HASH del .env) y los usuarios guardados
 * (colección `users`). Contraseñas con scrypt y sesión firmada que se revalida contra la base en cada petición.
 */
export class AuthService {
  /** Sesiones cerradas (por jti). Se purgan solas al caducar y, con archivo, sobreviven a un reinicio. */
  #revoked;
  #revocationListeners = new Set();

  /**
   * @param {object} options
   * @param {string} [options.adminEmail]
   * @param {string} [options.passwordHash]  Hash producido por passwordHasher.
   * @param {string} [options.sessionSecret] Si falta, se genera uno aleatorio para este proceso.
   * @param {object} [options.users] Repositorio de usuarios guardados (sin él, solo existe el Dueño integrado).
   * @param {object} [options.customers] Repositorio de cuentas de cliente (Etapa 6; sin él no hay sesiones de cliente).
   * @param {string} [options.revokedFile]   Archivo JSON donde persisten las sesiones cerradas (jti + caducidad). Sin él, solo en memoria.
   */
  constructor({
    adminEmail, passwordHash, sessionSecret,
    limiter, clock = () => new Date(), revokedFile = null, users = null, customers = null,
  } = {}) {
    this.users = users;
    this.customers = customers;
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
   * Comprueba las credenciales y devuelve `{ email, token, principal }`. El campo `email` se acepta como
   * correo del Dueño integrado o como usuario guardado. Mismo mensaje y mismo coste en cualquier fallo.
   * @param {{ email: unknown, password: unknown }} credentials
   * @param {string} clientId Identifica a quien intenta entrar (IP) para limitar intentos.
   */
  async login(credentials, clientId) {
    const { email: identifier, password } = validateCredentials(credentials);
    if (!this.isConfigured()) throw new ServiceUnavailableError(NOT_CONFIGURED_MESSAGE);
    this.limiter.assertAllowed(clientId);

    const principal = this.#resolveIdentity(identifier);
    // Siempre se verifica una contraseña (la del Dueño, la del usuario o el señuelo): un solo scrypt en todos los casos.
    const passwordMatches = await verifyPassword(password, this.#hashFor(principal));
    if (!(principal && passwordMatches)) {
      this.limiter.recordFailure(clientId);
      throw new UnauthorizedError(INVALID_CREDENTIALS_MESSAGE);
    }

    this.limiter.recordSuccess(clientId);
    const user = principal.builtIn ? null : this.users.findById(principal.id);
    if (user) await this.#recordLogin(user);
    return { email: principal.username, token: this.#issue(principal, user), principal };
  }

  /**
   * Inicio de sesión único (Etapa 6). Orden: Dueño del .env → usuario del panel (username) → cliente (correo).
   * Devuelve `{ kind: 'admin', token, principal }` o `{ kind: 'customer', token, customer }`. Mismo mensaje, mismo coste
   * (hash señuelo si no existe) y mismo límite por IP en cualquier fallo.
   * @param {{ identifier: unknown, password: unknown }} credentials
   */
  async signIn(credentials, clientId) {
    const { identifier, password } = validateIdentifier(credentials);
    this.limiter.assertAllowed(clientId);

    const identity = this.#resolveAnyIdentity(identifier);
    const passwordMatches = await verifyPassword(password, this.#hashOfIdentity(identity));
    if (!(identity && passwordMatches)) {
      this.limiter.recordFailure(clientId);
      throw new UnauthorizedError(INVALID_CREDENTIALS_MESSAGE);
    }

    this.limiter.recordSuccess(clientId);
    if (identity.kind === AUTH_KINDS.CUSTOMER) {
      await this.#recordCustomerLogin(identity.customer);
      return { kind: AUTH_KINDS.CUSTOMER, token: this.#issueCustomer(identity.customer), customer: toCustomerProfile(identity.customer) };
    }
    const { principal } = identity;
    const user = principal.builtIn ? null : this.users.findById(principal.id);
    if (user) await this.#recordLogin(user);
    return { kind: AUTH_KINDS.ADMIN, token: this.#issue(principal, user), principal };
  }

  /** Sesión abierta justo después de crear la cuenta (registro). */
  startCustomerSession(customer) {
    return this.#issueCustomer(customer);
  }

  /**
   * Sesión de cliente vigente: `{ jti, expiresAt, customer }` o `null`. Solo acepta tokens de audiencia `customer`.
   * Cada llamada revalida contra la base: la cuenta debe existir, estar activa y conservar su sessionVersion y su correo.
   */
  customerSessionOf(token) {
    if (!this.customers) return null;
    const session = readSession(this.sessionSecret, token, this.clock().getTime(), AUDIENCES.CUSTOMER);
    if (!session || session.uid === undefined || this.#revoked.has(session.jti)) return null;
    const customer = this.customers.findById(session.uid);
    const stillValid = customer && customer.active && customer.sessionVersion === session.sv && customer.email === session.email;
    return stillValid ? { jti: session.jti, expiresAt: session.expiresAt, customer: toCustomerProfile(customer) } : null;
  }

  /** Cambia la contraseña de un cliente y devuelve el token nuevo (la sesión actual sigue viva, las demás se cierran). */
  async changeCustomerPassword(customerId, input, clientId) {
    const { currentPassword, newPassword } = validatePasswordChange(input);
    const key = `password:${customerId}`;
    this.limiter.assertAllowed(key);

    const stored = this.customers.getById(customerId);
    if (!(await verifyPassword(currentPassword, stored.passwordHash))) {
      this.limiter.recordFailure(key);
      throw new ValidationError('No se pudo cambiar la contraseña', ['La contraseña actual no es correcta']);
    }
    this.limiter.recordSuccess(key);
    const errors = passwordErrors(newPassword, stored.email, 'newPassword');
    if (newPassword === currentPassword) errors.push('newPassword debe ser distinta de la actual');
    if (errors.length) throw new ValidationError('La contraseña nueva no es válida', errors);

    const passwordHash = await hashPassword(newPassword);
    const updated = await this.customers.transaction(async () => {
      const current = this.customers.getById(customerId);
      return this.customers.update(customerId, {
        passwordHash, sessionVersion: current.sessionVersion + 1, updatedAt: this.clock().toISOString(),
      });
    });
    return { token: this.#issueCustomer(updated) };
  }

  /** Cierra la sesión de cliente (idempotente): el token deja de valer hasta su caducidad. */
  async logoutCustomer(token) {
    const session = this.customerSessionOf(token);
    if (session) await this.#revoked.add(session.jti, session.expiresAt);
  }

  /** Devuelve el nombre del usuario si el token es válido, vigente, no revocado y sigue autorizado; si no, `null`. */
  verifySession(token) {
    return this.sessionOf(token)?.principal.username ?? null;
  }

  /**
   * Como `verifySession`, pero devuelve `{ jti, expiresAt, principal }` de la sesión vigente; si no, `null`.
   * Cada llamada revalida contra la base: el usuario debe existir, estar activo y conservar su sessionVersion y su rol,
   * así que desactivarlo o cambiarle la contraseña corta sus sesiones de inmediato.
   */
  sessionOf(token) {
    if (!this.isConfigured()) return null;
    const session = readSession(this.sessionSecret, token, this.clock().getTime());
    if (!session || this.#revoked.has(session.jti)) return null;
    const principal = this.#principalOf(session);
    return principal ? { jti: session.jti, expiresAt: session.expiresAt, principal } : null;
  }

  /** Cambia la contraseña de un usuario guardado y devuelve el token nuevo (la sesión actual sigue viva). */
  async changePassword(principal, input, clientId) {
    if (principal.builtIn) throw new ForbiddenError(BUILT_IN_PASSWORD_MESSAGE);
    const { currentPassword, newPassword } = validatePasswordChange(input);
    const key = `password:${principal.id}`;
    this.limiter.assertAllowed(key);

    const stored = this.users.getById(principal.id);
    if (!(await verifyPassword(currentPassword, stored.passwordHash))) {
      this.limiter.recordFailure(key);
      throw new ValidationError('No se pudo cambiar la contraseña', ['La contraseña actual no es correcta']);
    }
    this.limiter.recordSuccess(key);
    const errors = passwordErrors(newPassword, stored.username, 'newPassword');
    if (newPassword === currentPassword) errors.push('newPassword debe ser distinta de la actual');
    if (errors.length) throw new ValidationError('La contraseña nueva no es válida', errors);

    const passwordHash = await hashPassword(newPassword);
    const updated = await this.users.transaction(async () => {
      const current = this.users.getById(principal.id);
      return this.users.update(principal.id, {
        passwordHash, sessionVersion: current.sessionVersion + 1, updatedAt: this.clock().toISOString(),
      });
    });
    return { token: this.#issue(this.#userPrincipal(updated), updated) };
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

  /** Quién corresponde al identificador, o `null`: administración solo si está configurada; clientes siempre. */
  #resolveAnyIdentity(identifier) {
    if (this.isConfigured()) {
      const principal = this.#resolveIdentity(identifier);
      if (principal) return { kind: AUTH_KINDS.ADMIN, principal };
    }
    const email = normalizeCustomerEmail(identifier);
    const customer = this.customers?.findAll().find((candidate) => candidate.email === email && candidate.active);
    return customer ? { kind: AUTH_KINDS.CUSTOMER, customer } : null;
  }

  #hashOfIdentity(identity) {
    if (!identity) return DECOY_HASH;
    if (identity.kind === AUTH_KINDS.CUSTOMER) return identity.customer.passwordHash;
    return this.#hashFor(identity.principal);
  }

  #issueCustomer(customer) {
    return signSession(this.sessionSecret, {
      email: customer.email, uid: customer.id, sv: customer.sessionVersion, audience: AUDIENCES.CUSTOMER, now: this.clock().getTime(),
    });
  }

  async #recordCustomerLogin(customer) {
    try {
      await this.customers.update(customer.id, { lastLoginAt: this.clock().toISOString() });
    } catch (error) {
      console.error(`No se pudo guardar el último acceso de ${customer.id}:`, error);
    }
  }

  #emailMatches(candidate) {
    return digestsMatch(normalizeEmail(candidate), this.adminEmail);
  }

  #ownerPrincipal() {
    return { id: null, username: this.adminEmail, email: this.adminEmail, displayName: OWNER_DISPLAY_NAME, role: ROLES.OWNER, builtIn: true };
  }

  #userPrincipal(user) {
    return { id: user.id, username: user.username, email: user.username, displayName: user.displayName, role: user.role, builtIn: false };
  }

  /** Dueño integrado o usuario guardado ACTIVO que corresponde al identificador; si no, `null`. */
  #resolveIdentity(identifier) {
    if (this.#emailMatches(identifier)) return this.#ownerPrincipal();
    const username = normalizeUsername(identifier);
    const user = this.users?.findAll().find((candidate) => candidate.username === username && candidate.active);
    return user ? this.#userPrincipal(user) : null;
  }

  #hashFor(principal) {
    if (!principal) return DECOY_HASH;
    return principal.builtIn ? this.passwordHash : this.users.getById(principal.id).passwordHash;
  }

  #issue(principal, user) {
    const claims = principal.builtIn
      ? { email: principal.username, role: principal.role }
      : { email: principal.username, role: principal.role, uid: principal.id, sv: user.sessionVersion };
    return signSession(this.sessionSecret, { ...claims, now: this.clock().getTime() });
  }

  /** Quién es el dueño de la sesión según la base ahora mismo, o `null` si ya no vale. */
  #principalOf(session) {
    if (session.uid === undefined) {
      // Sesión del Dueño integrado (también las anteriores a la Etapa 5, que no llevan rol).
      return this.#emailMatches(session.email) ? this.#ownerPrincipal() : null;
    }
    const user = this.users?.findById(session.uid);
    const stillValid = user && user.active && user.sessionVersion === session.sv
      && user.role === session.role && user.username === session.email;
    return stillValid ? this.#userPrincipal(user) : null;
  }

  async #recordLogin(user) {
    try {
      await this.users.update(user.id, { lastLoginAt: this.clock().toISOString() });
    } catch (error) {
      console.error(`No se pudo guardar el último acceso de ${user.id}:`, error);
    }
  }
}

function validatePasswordChange(input) {
  const { currentPassword, newPassword } = input ?? {};
  const valid = [currentPassword, newPassword].every((v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_CREDENTIAL_LENGTH);
  if (!valid) throw new ValidationError('Indica la contraseña actual y la nueva');
  return { currentPassword, newPassword };
}

function validateIdentifier(input) {
  const { identifier, password } = input ?? {};
  const valid = [identifier, password].every((v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_CREDENTIAL_LENGTH);
  if (!valid) throw new ValidationError('Indica tu usuario o correo y la contraseña');
  return { identifier, password };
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
