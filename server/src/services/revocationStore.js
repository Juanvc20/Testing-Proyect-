import { readFileSync, promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Sesiones cerradas: identificador del token (`jti`) → instante de caducidad (ms).
 * Solo guarda `jti` y caducidad (nunca el token ni la cookie). Si recibe `filePath`, las
 * revocaciones sobreviven a un reinicio: se leen al crear el almacén y se escriben de forma
 * atómica (archivo temporal + rename) con las entradas ya caducadas podadas.
 */
export class RevocationStore {
  #entries = new Map();
  #filePath;
  #clock;
  #writeQueue = Promise.resolve();

  constructor({ filePath = null, clock = () => new Date() } = {}) {
    this.#filePath = filePath;
    this.#clock = clock;
    if (filePath) this.#load();
  }

  has(jti) {
    return this.#entries.has(jti);
  }

  /** Revoca `jti` hasta `expiresAt` (ms) y persiste. Devuelve la promesa de la escritura. */
  add(jti, expiresAt) {
    if (typeof jti !== 'string' || !jti) throw new TypeError('jti inválido');
    if (!Number.isFinite(expiresAt)) throw new TypeError('expiresAt inválido');
    this.#prune();
    this.#entries.set(jti, expiresAt);
    return this.#persist();
  }

  #prune() {
    const now = this.#clock().getTime();
    for (const [jti, expiresAt] of this.#entries) {
      if (expiresAt <= now) this.#entries.delete(jti);
    }
  }

  #load() {
    let raw;
    try {
      raw = readFileSync(this.#filePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`El archivo de sesiones revocadas está dañado (${this.#filePath}): ${err.message}`);
    }
    const entries = Array.isArray(parsed?.revoked) ? parsed.revoked : [];
    for (const entry of entries) {
      if (typeof entry?.jti === 'string' && Number.isFinite(entry.expiresAt)) {
        this.#entries.set(entry.jti, entry.expiresAt);
      }
    }
    this.#prune();
  }

  #persist() {
    if (!this.#filePath) return Promise.resolve();
    const revoked = [...this.#entries].map(([jti, expiresAt]) => ({ jti, expiresAt }));
    const json = JSON.stringify({ revoked }, null, 2);
    const file = this.#filePath;
    const write = async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, json, 'utf8');
      await fs.rename(tmp, file);
    };
    // La cola no se rompe si una escritura falla; el error sí llega a quien la pidió.
    const result = this.#writeQueue.then(write);
    this.#writeQueue = result.catch(() => {});
    return result;
  }
}
