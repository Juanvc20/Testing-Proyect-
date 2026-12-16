import { ValidationError } from './errors.js';
import { ROLES, ROLE_LIST } from './roles.js';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;
export const DISPLAY_NAME_MAX_LENGTH = 60;
export const USERNAME_PATTERN = /^[a-z0-9._-]{3,40}$/;

const CREATE_FIELDS = Object.freeze(['username', 'displayName', 'role', 'password']);
const UPDATE_FIELDS = Object.freeze(['displayName', 'role', 'active', 'password']);

/** Nombre de usuario canónico: sin espacios en los extremos y en minúsculas. */
export function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** Errores de una contraseña nueva (lista vacía si es válida). No puede ser igual al usuario. */
export function passwordErrors(password, username, field = 'password') {
  if (typeof password !== 'string') return [`${field} es obligatoria`];
  const errors = [];
  if (password.length < PASSWORD_MIN_LENGTH) errors.push(`${field} debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`);
  if (password.length > PASSWORD_MAX_LENGTH) errors.push(`${field} no puede pasar de ${PASSWORD_MAX_LENGTH} caracteres`);
  if (username && password.trim().toLowerCase() === username) errors.push(`${field} no puede ser igual al nombre de usuario`);
  return errors;
}

/** Valida el alta de un usuario. Devuelve datos normalizados (con la contraseña en claro, que el servicio hashea). */
export function validateNewUser(input) {
  const body = asObject(input);
  const unknown = Object.keys(body).filter((key) => !CREATE_FIELDS.includes(key));
  const username = normalizeUsername(body.username);
  const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
  const errors = unknown.map((key) => `campo desconocido: ${key}`);

  if (!USERNAME_PATTERN.test(username)) {
    errors.push('username debe tener de 3 a 40 caracteres: minúsculas, números, punto, guion y guion bajo');
  }
  errors.push(...displayNameErrors(displayName));
  if (!ROLE_LIST.includes(body.role)) errors.push(`role debe ser uno de: ${ROLE_LIST.join(', ')}`);
  errors.push(...passwordErrors(body.password, username));

  if (errors.length) throw new ValidationError('El usuario tiene datos inválidos', errors);
  return { username, displayName, role: body.role, password: body.password };
}

/** Valida un PATCH de usuario: solo `displayName`, `role`, `active` y `password`, al menos uno. */
export function validateUserUpdate(input, { username }) {
  const body = asObject(input);
  const keys = Object.keys(body);
  const errors = keys.filter((key) => !UPDATE_FIELDS.includes(key)).map((key) => `campo no editable: ${key}`);
  if (keys.length === 0) errors.push(`indica al menos un campo: ${UPDATE_FIELDS.join(', ')}`);

  const changes = {};
  if ('displayName' in body) {
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    errors.push(...displayNameErrors(displayName));
    changes.displayName = displayName;
  }
  if ('role' in body) {
    if (!ROLE_LIST.includes(body.role)) errors.push(`role debe ser uno de: ${ROLE_LIST.join(', ')}`);
    changes.role = body.role;
  }
  if ('active' in body) {
    if (typeof body.active !== 'boolean') errors.push('active debe ser verdadero o falso');
    changes.active = body.active;
  }
  if ('password' in body) {
    errors.push(...passwordErrors(body.password, username));
    changes.password = body.password;
  }

  if (errors.length) throw new ValidationError('La edición del usuario tiene datos inválidos', errors);
  return changes;
}

/** Registro nuevo para guardar (el hash lo calcula el servicio). Empieza activo y con sessionVersion 1. */
export function newUserRecord({ username, displayName, role }, { passwordHash, at }) {
  return {
    username, displayName, role, active: true, passwordHash, sessionVersion: 1, createdAt: at, updatedAt: at,
  };
}

/** Vista para la API: nunca incluye `passwordHash` ni `sessionVersion`. */
export function toUserView(user) {
  const view = {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
  return user.lastLoginAt ? { ...view, lastLoginAt: user.lastLoginAt } : view;
}

/** ¿Este cambio de rol, activación o contraseña debe cerrar las sesiones abiertas del usuario? */
export function invalidatesSessions(user, changes) {
  return 'password' in changes
    || (changes.role !== undefined && changes.role !== user.role)
    || (changes.active === false && user.active);
}

export const isOwnerRole = (role) => role === ROLES.OWNER;

function displayNameErrors(displayName) {
  if (!displayName) return ['displayName es obligatorio'];
  if (displayName.length > DISPLAY_NAME_MAX_LENGTH) return [`displayName no puede pasar de ${DISPLAY_NAME_MAX_LENGTH} caracteres`];
  return [];
}

function asObject(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('El cuerpo debe ser un objeto JSON');
  }
  return input;
}
