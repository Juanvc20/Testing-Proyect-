import { promises as fs } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { planVehicleBatches, APPLIED_BATCHES_META } from './seedBatches.js';

/** Campo que identifica a cada documento de cada colección. */
const COLLECTION_KEYS = Object.freeze({
  parts: 'sku',
  orders: 'id',
  complaints: 'id',
  requests: 'id',
  movements: 'id',
  usedVehicles: 'sku',
  users: 'id',
  customers: 'id',
  vehicleRequests: 'id',
});
const COLLECTION_NAMES = Object.keys(COLLECTION_KEYS);
const INITIALIZED_META = 'collections';
const LOCK_KEY = 7_414_001; // identifica el cerrojo "una sola instancia de AutoCore escribe"
const DEFAULT_LOCK_TIMEOUT_MS = 60_000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS documents (
     collection text NOT NULL,
     key        text NOT NULL,
     seq        bigint GENERATED ALWAYS AS IDENTITY,
     data       jsonb NOT NULL,
     PRIMARY KEY (collection, key)
   )`,
  'CREATE INDEX IF NOT EXISTS documents_order ON documents (collection, seq)',
  'CREATE TABLE IF NOT EXISTS counters (prefix text PRIMARY KEY, value bigint NOT NULL)',
  'CREATE TABLE IF NOT EXISTS meta (name text PRIMARY KEY, value jsonb NOT NULL)',
];

const emptyData = () => ({
  meta: { counters: {} },
  ...Object.fromEntries(COLLECTION_NAMES.map((name) => [name, []])),
});

/**
 * Almacén de documentos respaldado por PostgreSQL, con la misma interfaz que JsonStore
 * (`collection`, `nextId`, `transaction`), así que repositorios y servicios no cambian.
 *
 * Los datos viven en memoria y cada transacción confirmada se guarda en PostgreSQL de forma atómica
 * (solo se escriben los documentos que cambiaron). Si el guardado falla, la memoria vuelve al estado
 * anterior. Un cerrojo de PostgreSQL asegura que solo una instancia de la aplicación escriba a la vez.
 */
export class PostgresStore {
  #db;
  #lockTimeoutMs;
  #data = emptyData();
  /** Lo último guardado: colección → (clave → JSON) y contadores. Sirve para calcular qué cambió. */
  #saved = new Map();
  #savedCounters = {};
  /** Lotes de vehículos del seed ya aplicados (guardados en la tabla `meta`). */
  #appliedBatches = [];
  #savedBatches = [];
  #txContext = new AsyncLocalStorage();
  #txLock = Promise.resolve();

  constructor({ db, lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS }) {
    if (!db) throw new Error('PostgresStore necesita una conexión (db)');
    this.#db = db;
    this.#lockTimeoutMs = lockTimeoutMs;
    for (const name of COLLECTION_NAMES) this.#saved.set(name, new Map());
  }

  /**
   * Prepara las tablas, toma el cerrojo y carga los datos. Las colecciones que aún no se habían
   * inicializado se llenan con `importFile` (un db.json anterior, si existe) o, si no, con `seedFile`.
   * Una colección ya inicializada nunca se vuelve a sembrar, aunque esté vacía.
   */
  async load({ seedFile = null, importFile = null } = {}) {
    await this.#db.acquireLock(LOCK_KEY, { timeoutMs: this.#lockTimeoutMs });
    for (const statement of SCHEMA) await this.#db.query(statement);

    const [documents, counters, meta, batches] = await Promise.all([
      this.#db.query('SELECT collection, data FROM documents ORDER BY seq'),
      this.#db.query('SELECT prefix, value::int AS value FROM counters'),
      this.#db.query('SELECT value FROM meta WHERE name = $1', [INITIALIZED_META]),
      this.#db.query('SELECT value FROM meta WHERE name = $1', [APPLIED_BATCHES_META]),
    ]);
    this.#appliedBatches = [...(batches.rows[0]?.value ?? [])];
    this.#savedBatches = this.#appliedBatches;
    const data = emptyData();
    for (const { collection, data: doc } of documents.rows) data[collection]?.push(doc);
    data.meta.counters = Object.fromEntries(counters.rows.map(({ prefix, value }) => [prefix, value]));
    this.#data = data;
    this.#rememberSaved();

    const initialized = new Set(meta.rows[0]?.value ?? []);
    const pending = COLLECTION_NAMES.filter((name) => !initialized.has(name));
    if (pending.length > 0) await this.#initialize(pending, initialized, { seedFile, importFile });
    await this.#applySeedBatches(seedFile);
    return this;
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
   * Aplica `mutator` a los datos y guarda los cambios en PostgreSQL. Si el mutator lanza o el guardado
   * falla, nada cambia. Las transacciones corren de una en una; una anidada se une a la exterior.
   */
  transaction(mutator) {
    if (this.#txContext.getStore()) return Promise.resolve().then(() => mutator(this.#data));
    const run = () => this.#txContext.run(true, async () => {
      const snapshot = structuredClone(this.#data);
      try {
        const result = await mutator(this.#data);
        await this.#save();
        return result;
      } catch (error) {
        this.#data = snapshot;
        throw error;
      }
    });
    const result = this.#txLock.then(run, run);
    this.#txLock = result.catch(() => {});
    return result;
  }

  /** Cierra la conexión y libera el cerrojo. */
  async close() {
    await this.#txLock;
    await this.#db.close();
  }

  /** Añade (una sola vez por lote) los vehículos del seed que esta base aún no recibió. */
  async #applySeedBatches(seedFile) {
    const plan = planVehicleBatches({
      vehicles: this.#data.usedVehicles, counters: this.#data.meta.counters, applied: this.#appliedBatches, seed: await readJsonIfExists(seedFile),
    });
    if (!plan) return;
    this.#data.usedVehicles = [...this.#data.usedVehicles, ...plan.toAdd];
    this.#data.meta.counters = plan.counters;
    this.#appliedBatches = plan.applied;
    await this.#save();
  }

  async #initialize(pending, initialized, { seedFile, importFile }) {
    const [imported, seed] = await Promise.all([readJsonIfExists(importFile), readJsonIfExists(seedFile)]);
    for (const name of pending) {
      const source = [imported?.[name], seed?.[name]].find(Array.isArray) ?? [];
      this.#data[name] = structuredClone(source);
    }
    const counters = this.#data.meta.counters;
    for (const source of [imported, seed]) {
      for (const [prefix, value] of Object.entries(source?.meta?.counters ?? {})) {
        if (!(prefix in counters)) counters[prefix] = value;
      }
    }
    await this.#save({ initializedCollections: [...initialized, ...pending] });
  }

  /** Guarda en una sola transacción SQL todo lo que cambió desde la última vez. */
  async #save({ initializedCollections = null } = {}) {
    const changes = this.#diff();
    const batchesChanged = JSON.stringify(this.#appliedBatches) !== JSON.stringify(this.#savedBatches);
    const hasChanges = changes.upserts.length > 0 || changes.deletes.length > 0 || changes.counters.length > 0 || batchesChanged;
    if (!hasChanges && !initializedCollections) return;

    await this.#db.transaction(async (tx) => {
      for (const { collection, keys, jsons } of changes.upserts) {
        await tx.query(
          `INSERT INTO documents (collection, key, data)
           SELECT $1, t.key, t.data::jsonb FROM unnest($2::text[], $3::text[]) AS t(key, data)
           ON CONFLICT (collection, key) DO UPDATE SET data = EXCLUDED.data`,
          [collection, keys, jsons],
        );
      }
      for (const { collection, keys } of changes.deletes) {
        await tx.query('DELETE FROM documents WHERE collection = $1 AND key = ANY($2::text[])', [collection, keys]);
      }
      if (changes.counters.length > 0) {
        await tx.query(
          `INSERT INTO counters (prefix, value)
           SELECT t.prefix, t.value FROM unnest($1::text[], $2::bigint[]) AS t(prefix, value)
           ON CONFLICT (prefix) DO UPDATE SET value = EXCLUDED.value`,
          [changes.counters.map(([prefix]) => prefix), changes.counters.map(([, value]) => value)],
        );
      }
      if (batchesChanged) {
        await tx.query(
          `INSERT INTO meta (name, value) VALUES ($1, $2::jsonb)
           ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value`,
          [APPLIED_BATCHES_META, JSON.stringify(this.#appliedBatches)],
        );
      }
      if (initializedCollections) {
        await tx.query(
          `INSERT INTO meta (name, value) VALUES ($1, $2::jsonb)
           ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value`,
          [INITIALIZED_META, JSON.stringify(initializedCollections)],
        );
      }
    });
    this.#rememberSaved();
  }

  #diff() {
    const upserts = [];
    const deletes = [];
    for (const [collection, keyField] of Object.entries(COLLECTION_KEYS)) {
      const saved = this.#saved.get(collection);
      const current = new Map(this.#data[collection].map((doc) => [String(doc[keyField]), JSON.stringify(doc)]));
      const changed = [...current].filter(([key, json]) => saved.get(key) !== json);
      const removed = [...saved.keys()].filter((key) => !current.has(key));
      if (changed.length > 0) upserts.push({ collection, keys: changed.map(([key]) => key), jsons: changed.map(([, json]) => json) });
      if (removed.length > 0) deletes.push({ collection, keys: removed });
    }
    const counters = Object.entries(this.#data.meta.counters).filter(([prefix, value]) => this.#savedCounters[prefix] !== value);
    return { upserts, deletes, counters };
  }

  #rememberSaved() {
    for (const [collection, keyField] of Object.entries(COLLECTION_KEYS)) {
      this.#saved.set(collection, new Map(this.#data[collection].map((doc) => [String(doc[keyField]), JSON.stringify(doc)])));
    }
    this.#savedCounters = { ...this.#data.meta.counters };
    this.#savedBatches = [...this.#appliedBatches];
  }
}

async function readJsonIfExists(filePath) {
  if (!filePath) return null;
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
