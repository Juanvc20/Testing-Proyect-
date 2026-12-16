import { ValidationError } from './errors.js';
import { validatePhone } from './order.js';
import { passwordErrors } from './user.js';

export const CUSTOMER_NAME_MAX_LENGTH = 100;
export const CUSTOMER_EMAIL_MAX_LENGTH = 120;
export const CUSTOMER_ID_PREFIX = 'CL';

/** Forma razonable de un correo: algo@dominio.tld, sin espacios. No pretende cubrir toda la RFC 5322. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

const REGISTER_FIELDS = Object.freeze(['name', 'email', 'phone', 'password']);
const PROFILE_FIELDS = Object.freeze(['name', 'phone']);
const STAFF_UPDATE_FIELDS = Object.freeze(['active', 'password']);

/** Correo canónico: sin espacios en los extremos y en minúsculas. */
export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** Valida el registro de una cuenta: { name, email, phone, password }. Devuelve datos normalizados (con la contraseña en claro). */
export function validateRegistration(input) {
  const body = asObject(input);
  const errors = Object.keys(body).filter((key) => !REGISTER_FIELDS.includes(key)).map((key) => `campo desconocido: ${key}`);
  const name = nameOf(body.name, errors);
  const email = emailOf(body.email, errors);
  const phone = validatePhone(body.phone, errors);
  errors.push(...passwordErrors(body.password, email));

  if (errors.length) throw new ValidationError('La cuenta tiene datos inválidos', errors);
  return { name, email, phone, password: body.password };
}

/** Valida PATCH /api/my/profile: { name?, phone? }, al menos uno. */
export function validateProfileUpdate(input) {
  const body = asObject(input);
  const keys = Object.keys(body);
  const errors = keys.filter((key) => !PROFILE_FIELDS.includes(key)).map((key) => `campo no editable: ${key}`);
  if (keys.length === 0) errors.push(`indica al menos un campo: ${PROFILE_FIELDS.join(', ')}`);

  const changes = {};
  if ('name' in body) changes.name = nameOf(body.name, errors);
  if ('phone' in body) changes.phone = validatePhone(body.phone, errors);

  if (errors.length) throw new ValidationError('El perfil tiene datos inválidos', errors);
  return changes;
}

/** Valida PATCH /api/customers/:id (solo Dueño): { active?, password? }, al menos uno. */
export function validateStaffUpdate(input, { email }) {
  const body = asObject(input);
  const keys = Object.keys(body);
  const errors = keys.filter((key) => !STAFF_UPDATE_FIELDS.includes(key)).map((key) => `campo no editable: ${key}`);
  if (keys.length === 0) errors.push(`indica al menos un campo: ${STAFF_UPDATE_FIELDS.join(', ')}`);

  const changes = {};
  if ('active' in body) {
    if (typeof body.active !== 'boolean') errors.push('active debe ser verdadero o falso');
    changes.active = body.active;
  }
  if ('password' in body) {
    errors.push(...passwordErrors(body.password, email));
    changes.password = body.password;
  }

  if (errors.length) throw new ValidationError('La edición de la cuenta tiene datos inválidos', errors);
  return changes;
}

/** Registro nuevo para guardar (el hash lo calcula el servicio). Empieza activo y con sessionVersion 1. */
export function newCustomerRecord({ name, email, phone }, { passwordHash, at }) {
  return {
    name, email, phone, active: true, passwordHash, sessionVersion: 1, createdAt: at, updatedAt: at, lastLoginAt: null,
  };
}

/** Vista para el personal (Dueño y vendedor): datos de contacto y estado. Nunca `passwordHash` ni `sessionVersion`. */
export function toCustomerView(customer) {
  return {
    id: customer.id,
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    active: customer.active,
    createdAt: customer.createdAt,
    updatedAt: customer.updatedAt,
    lastLoginAt: customer.lastLoginAt ?? null,
  };
}

/** Vista para el propio cliente. Nunca `passwordHash` ni `sessionVersion`. */
export const toCustomerProfile = ({ id, name, email, phone, createdAt }) => ({ id, name, email, phone, createdAt });

/** ¿Este cambio debe cerrar las sesiones abiertas del cliente? */
export const invalidatesCustomerSessions = (customer, changes) => 'password' in changes || (changes.active === false && customer.active);

function nameOf(value, errors) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) errors.push('name es obligatorio');
  else if (name.length > CUSTOMER_NAME_MAX_LENGTH) errors.push(`name no puede pasar de ${CUSTOMER_NAME_MAX_LENGTH} caracteres`);
  return name;
}

function emailOf(value, errors) {
  const email = normalizeEmail(value);
  if (!email) errors.push('email es obligatorio');
  else if (email.length > CUSTOMER_EMAIL_MAX_LENGTH) errors.push(`email no puede pasar de ${CUSTOMER_EMAIL_MAX_LENGTH} caracteres`);
  else if (!EMAIL_PATTERN.test(email)) errors.push('email no tiene un formato válido');
  return email;
}

function asObject(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('El cuerpo debe ser un objeto JSON');
  }
  return input;
}
