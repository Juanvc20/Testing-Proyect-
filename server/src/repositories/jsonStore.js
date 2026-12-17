import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { planVehicleBatches, APPLIED_BATCHES_META } from './seedBatches.js';

const EMPTY_DB = () => ({ meta: { counters: {} }, parts: [], orders: [], complaints: [], requests: [], movements: [], usedVehicles: [], users: [], customers: [], vehicleRequests: [] });

/**
 * Almacén de documentos respaldado por un archivo JSON.
 * Mantiene los datos en memoria y persiste cada cambio con escritura atómica
 * (archivo temporal + rename). Las escrituras se encolan para que nunca se pisen.
 *
 * Si no se pasa `filePath`, funciona solo en memoria (útil en tests).
 */
export class JsonStore {
  #filePath;
  #data = EMPTY_DB();
  #writeQueue = Promise.resolve();

  constructor({ filePath = null, initialData = null } = {}) {
    this.#filePath = filePath;
    if (initialData) this.#data = { ...EMPTY_DB(), ...structuredClone(initialData) };
  }

  /**
   * Carga el archivo; si no existe, lo crea a partir de `seedFile`.
   * Si existe pero le faltan colecciones que el seed sí trae (p. ej. `usedVehicles` en una base
   * creada antes de la Etapa 2), se completan desde el seed sin tocar las colecciones existentes.
   */
  async load({ seedFile } = {}) {
    if (!this.#filePath) return this;
    let raw;
    try {
      raw = await fs.readFile(this.#filePath, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const seed = seedFile ? JSON.parse(await fs.readFile(seedFile, 'utf8')) : {};
      this.#data = { ...EMPTY_DB(), ...seed };
      this.#applySeedBatches(seed);
      await this.#persist();
      return this;
    }
    const stored = JSON.parse(raw);
    const seed = seedFile ? JSON.parse(await fs.readFile(seedFile, 'utf8')) : {};
    const { data, completed } = completeMissingCollections(stored, seed);
    this.#data = { ...EMPTY_DB(), ...data };
    const batchesApplied = this.#applySeedBatches(seed);
    if (completed.length > 0 || batchesApplied) await this.#persist();
    return this;
  }

  /** Añade los vehículos de los lotes del seed que esta base aún no aplicó. Devuelve `true` si algo cambió. */
  #applySeedBatches(seed) {
    const meta = this.#data.meta;
    const plan = planVehicleBatches({
      vehicles: this.#data.usedVehicles, counters: meta.counters ?? {}, applied: meta[APPLIED_BATCHES_META] ?? [], seed,
    });
    if (!plan) return false;
    this.#data.usedVehicles = [...this.#data.usedVehicles, ...plan.toAdd];
    this.#data.meta = { ...meta, counters: plan.counters, [APPLIED_BATCHES_META]: plan.applied };
    return true;
  }

  collection(name) {
    if (!Array.isArray(this.#data[name])) throw new Error(`Colección desconocida: ${name}`);
    return this.#data[name];
  }

  /** Siguiente id con prefijo, p. ej. nextId('QJ', 4) → "QJ-0486". */
  nextId(prefix, width = 4) {
    const counters = this.#data.meta.counters;
    counters[prefix] = (counters[prefix] ?? 0) + 1;
    return `${prefix}-${String(counters[prefix]).padStart(width, '0')}`;
  }

  /**
   * Aplica `mutator` a los datos y persiste. Si el mutator lanza, nada se guarda.
   * Las transacciones se ejecutan de una en una; una transacción anidada
   * (llamada desde dentro de otra) se une a la exterior en lugar de esperar.
   */
  transaction(mutator) {
    if (this.#txContext.getStore()) return Promise.resolve().then(() => mutator(this.#data));
    const run = () => this.#txContext.run(true, async () => {
      const snapshot = structuredClone(this.#data);
      try {
        const result = await mutator(this.#data);
        await this.#persist();
        return result;
      } catch (err) {
        this.#data = snapshot;
        throw err;
      }
    });
    const result = this.#txLock.then(run, run);
    this.#txLock = result.catch(() => {});
    return result;
  }

  #txContext = new AsyncLocalStorage();
  #txLock = Promise.resolve();

  #persist() {
    if (!this.#filePath) return Promise.resolve();
    const json = JSON.stringify(this.#data, null, 2);
    const file = this.#filePath;
    this.#writeQueue = this.#writeQueue.then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, json, 'utf8');
      await fs.rename(tmp, file);
    });
    return this.#writeQueue;
  }
}

/**
 * Devuelve una copia de `stored` con las colecciones (arreglos) que le faltan y que `seed` trae.
 * Los contadores de id que el archivo no tiene también se toman del seed. Nada de lo existente se modifica.
 * @returns {{ data: object, completed: string[] }} `completed` lista las colecciones añadidas.
 */
function completeMissingCollections(stored, seed) {
  const completed = Object.keys(seed).filter((name) => Array.isArray(seed[name]) && !(name in stored));
  if (completed.length === 0) return { data: stored, completed };
  const data = { ...stored };
  for (const name of completed) data[name] = structuredClone(seed[name]);
  const counters = { ...(stored.meta?.counters ?? {}) };
  for (const [prefix, value] of Object.entries(seed.meta?.counters ?? {})) {
    if (!(prefix in counters)) counters[prefix] = value;
  }
  data.meta = { ...(stored.meta ?? {}), counters };
  return { data, completed };
}
