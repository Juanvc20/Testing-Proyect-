import { NotFoundError } from '../domain/errors.js';

/**
 * Repositorio genérico sobre una colección del JsonStore.
 * Devuelve copias para que nadie modifique el estado interno sin pasar por el repositorio.
 */
export class CollectionRepository {
  constructor(store, { collection, key = 'id', label = 'registro', idPrefix = null }) {
    this.store = store;
    this.collection = collection;
    this.key = key;
    this.label = label;
    this.idPrefix = idPrefix;
  }

  #items() { return this.store.collection(this.collection); }

  findAll() { return structuredClone(this.#items()); }

  findById(id) {
    const item = this.#items().find((x) => x[this.key] === id);
    return item ? structuredClone(item) : null;
  }

  getById(id) {
    const item = this.findById(id);
    if (!item) throw new NotFoundError(`${this.label} ${id} no existe`);
    return item;
  }

  exists(id) { return this.#items().some((x) => x[this.key] === id); }

  async create(entity) {
    return this.store.transaction(() => {
      const item = { ...entity };
      if (this.idPrefix && !item[this.key]) item[this.key] = this.store.nextId(this.idPrefix);
      this.#items().push(item);
      return structuredClone(item);
    });
  }

  async update(id, changes) {
    return this.store.transaction(() => {
      const items = this.#items();
      const i = items.findIndex((x) => x[this.key] === id);
      if (i < 0) throw new NotFoundError(`${this.label} ${id} no existe`);
      items[i] = { ...items[i], ...changes, [this.key]: id };
      return structuredClone(items[i]);
    });
  }

  async remove(id) {
    return this.store.transaction(() => {
      const items = this.#items();
      const i = items.findIndex((x) => x[this.key] === id);
      if (i < 0) throw new NotFoundError(`${this.label} ${id} no existe`);
      items.splice(i, 1);
    });
  }

  /** Ejecuta varias operaciones del store como una sola unidad (todo o nada). */
  transaction(fn) { return this.store.transaction(fn); }
}
