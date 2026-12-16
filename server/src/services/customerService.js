import { ConflictError } from '../domain/errors.js';
import {
  validateRegistration, validateProfileUpdate, validateStaffUpdate, newCustomerRecord, toCustomerView, toCustomerProfile,
  invalidatesCustomerSessions, normalizeEmail,
} from '../domain/customer.js';
import { normalizeUsername } from '../domain/user.js';
import { hashPassword } from './passwordHasher.js';
import { OrderRateLimiter } from './orderRateLimiter.js';

export const MAX_REGISTRATIONS_PER_WINDOW = 5;
export const REGISTRATION_WINDOW_MS = 60 * 60 * 1000;
const REGISTRATION_LIMIT_MESSAGE = 'Se crearon demasiadas cuentas desde esta conexión: espera un rato e inténtalo de nuevo';
/** Mismo mensaje para un correo ya registrado, el del Dueño integrado o el de un usuario del panel: no delata cuál es. */
export const UNAVAILABLE_EMAIL_MESSAGE = 'No se pudo crear la cuenta con ese correo: usa otro o inicia sesión';
const INTERNAL_CLIENT = 'interno';

const digitsOnly = (text) => text.replace(/\D/g, '');

/**
 * Cuentas de cliente (Etapa 6): registro público, perfil propio y gestión por el personal. Sin verificación
 * por correo ni recuperación automática: la contraseña la restablece el Dueño desde el panel.
 * El inicio de sesión y los tokens viven en AuthService.
 */
export class CustomerService {
  constructor({
    customers, users = null, ownerEmail = '', limiter, clock = () => new Date(), maxRegistrations = MAX_REGISTRATIONS_PER_WINDOW,
  }) {
    this.customers = customers;
    this.users = users;
    this.ownerEmail = normalizeEmail(ownerEmail);
    this.clock = clock;
    this.limiter = limiter ?? new OrderRateLimiter({
      maxOrders: maxRegistrations, windowMs: REGISTRATION_WINDOW_MS, clock, message: REGISTRATION_LIMIT_MESSAGE,
    });
  }

  /**
   * Crea la cuenta y devuelve el registro guardado (con hash: solo para que AuthService abra la sesión).
   * El cupo por IP se gasta con cualquier cuerpo válido, también si el correo ya existe, para que no sirva de
   * sondeo de correos.
   */
  async register(input, clientId = INTERNAL_CLIENT) {
    const data = validateRegistration(input);
    this.limiter.consume(clientId);
    if (this.#isReserved(data.email)) throw new ConflictError(UNAVAILABLE_EMAIL_MESSAGE);

    const at = this.clock().toISOString();
    const passwordHash = await hashPassword(data.password);
    const record = { ...newCustomerRecord(data, { passwordHash, at }), lastLoginAt: at };
    return this.customers.transaction(async () => {
      if (this.#isReserved(data.email) || this.#emailTaken(data.email)) throw new ConflictError(UNAVAILABLE_EMAIL_MESSAGE);
      return this.customers.create(record);
    });
  }

  /** Lista para el personal con búsqueda `q` por nombre, correo o teléfono. Más recientes primero. */
  list(query = {}) {
    const q = String(query.q ?? '').trim().toLowerCase();
    const qDigits = digitsOnly(q);
    const matches = (customer) => !q
      || [customer.name, customer.email, customer.phone].some((value) => value.toLowerCase().includes(q))
      || (qDigits.length > 0 && /^[\d\s+\-()]+$/.test(q) && digitsOnly(customer.phone).includes(qDigits));
    const items = this.customers.findAll()
      .filter(matches)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .map(toCustomerView);
    return { total: items.length, items };
  }

  /** Solo el Dueño: activar o desactivar y restablecer la contraseña (ambos cortan las sesiones abiertas). */
  async update(id, input) {
    const current = this.customers.getById(id);
    const { password, ...changes } = validateStaffUpdate(input, { email: current.email });
    const passwordHash = password === undefined ? null : await hashPassword(password);
    const updated = await this.customers.transaction(async () => {
      const fresh = this.customers.getById(id);
      const bump = invalidatesCustomerSessions(fresh, { ...changes, ...(passwordHash ? { password: true } : {}) });
      return this.customers.update(id, {
        ...changes,
        ...(passwordHash ? { passwordHash } : {}),
        ...(bump ? { sessionVersion: fresh.sessionVersion + 1 } : {}),
        updatedAt: this.clock().toISOString(),
      });
    });
    return toCustomerView(updated);
  }

  profile(id) {
    return toCustomerProfile(this.customers.getById(id));
  }

  /** El cliente edita solo su nombre y su teléfono; el correo no se cambia. */
  async updateProfile(id, input) {
    const changes = validateProfileUpdate(input);
    const updated = await this.customers.update(id, { ...changes, updatedAt: this.clock().toISOString() });
    return toCustomerProfile(updated);
  }

  #emailTaken(email) {
    return this.customers.findAll().some((customer) => customer.email === email);
  }

  #isReserved(email) {
    if (this.ownerEmail && email === this.ownerEmail) return true;
    return Boolean(this.users?.findAll().some((user) => user.username === normalizeUsername(email)));
  }
}
