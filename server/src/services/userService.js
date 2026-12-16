import { ConflictError } from '../domain/errors.js';
import {
  validateNewUser, validateUserUpdate, newUserRecord, toUserView, invalidatesSessions, normalizeUsername, isOwnerRole,
} from '../domain/user.js';
import { hashPassword } from './passwordHasher.js';

const UNAVAILABLE_USERNAME_MESSAGE = 'Ese nombre de usuario no está disponible';
const SELF_LOCKOUT_MESSAGE = 'No puedes desactivarte ni quitarte el rol de Dueño a ti mismo: pídeselo a otro Dueño';
const SELF_PASSWORD_MESSAGE = 'Para cambiar tu propia contraseña usa «Cambiar contraseña» en la cabecera del panel';

/**
 * Cuentas del panel (solo las gestiona el Dueño). El Dueño integrado del .env no vive aquí: no aparece
 * en la colección, no se edita ni se desactiva, y su nombre queda reservado.
 */
export class UserService {
  constructor({ users, ownerEmail = '', clock = () => new Date() }) {
    this.users = users;
    this.ownerEmail = normalizeUsername(ownerEmail);
    this.clock = clock;
  }

  list() {
    const items = this.users.findAll()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(toUserView);
    return { total: items.length, items, builtInOwner: this.#builtInOwner() };
  }

  async create(input) {
    const data = validateNewUser(input);
    if (this.#isReserved(data.username)) throw new ConflictError(UNAVAILABLE_USERNAME_MESSAGE);
    const passwordHash = await hashPassword(data.password);
    const record = newUserRecord(data, { passwordHash, at: this.clock().toISOString() });

    const created = await this.users.transaction(async () => {
      if (this.users.findAll().some((user) => user.username === data.username)) throw new ConflictError(UNAVAILABLE_USERNAME_MESSAGE);
      return this.users.create(record);
    });
    return toUserView(created);
  }

  /**
   * Edita nombre, rol, activación o restablece la contraseña. Restablecer, desactivar o cambiar el rol
   * suben `sessionVersion` y cortan las sesiones abiertas del usuario. `actor` es el principal que actúa.
   */
  async update(id, input, actor) {
    const current = this.users.getById(id);
    const { password, ...changes } = validateUserUpdate(input, { username: current.username });
    const isSelf = actor?.id === id;
    if (isSelf && ((changes.active === false) || (changes.role !== undefined && !isOwnerRole(changes.role)))) {
      throw new ConflictError(SELF_LOCKOUT_MESSAGE);
    }
    if (isSelf && password !== undefined) throw new ConflictError(SELF_PASSWORD_MESSAGE);

    const passwordHash = password === undefined ? null : await hashPassword(password);
    const updated = await this.users.transaction(async () => {
      const fresh = this.users.getById(id);
      const patch = { ...changes, ...(passwordHash ? { passwordHash } : {}) };
      const bump = invalidatesSessions(fresh, { ...changes, ...(passwordHash ? { password: true } : {}) });
      return this.users.update(id, {
        ...patch,
        ...(bump ? { sessionVersion: fresh.sessionVersion + 1 } : {}),
        updatedAt: this.clock().toISOString(),
      });
    });
    return toUserView(updated);
  }

  #isReserved(username) {
    return Boolean(this.ownerEmail) && username === this.ownerEmail;
  }

  #builtInOwner() {
    return this.ownerEmail ? { username: this.ownerEmail, displayName: 'Dueño', role: 'dueno', builtIn: true } : null;
  }
}
