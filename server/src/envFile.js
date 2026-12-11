import { promises as fs } from 'node:fs';

const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const NEWLINE = '\n';

/**
 * Carga un archivo .env en process.env si existe (no pisa variables ya definidas).
 * Un archivo ausente no es un error; cualquier otro problema sí lo es.
 */
export function loadOptionalEnvFile(filePath) {
  try {
    process.loadEnvFile(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/** Lee un archivo de texto; devuelve '' si no existe. */
export async function readTextIfExists(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }
}

/** Valor de una variable dentro del contenido de un .env, o `undefined`. */
export function readEnvEntry(content, name) {
  const line = content.split(/\r?\n/).find((l) => ENV_LINE.exec(l)?.[1] === name);
  return line === undefined ? undefined : line.slice(line.indexOf('=') + 1).trim();
}

/**
 * Devuelve el contenido del .env con las variables dadas actualizadas o añadidas,
 * conservando el resto de líneas. No modifica `content`.
 */
export function upsertEnvEntries(content, entries) {
  const pending = new Map(Object.entries(entries));
  const lines = content === '' ? [] : content.replace(/\r?\n$/, '').split(/\r?\n/);
  const updated = lines.map((line) => {
    const name = ENV_LINE.exec(line)?.[1];
    if (!name || !pending.has(name)) return line;
    const value = pending.get(name);
    pending.delete(name);
    return `${name}=${value}`;
  });
  const appended = [...pending].map(([name, value]) => `${name}=${value}`);
  return [...updated, ...appended].join(NEWLINE) + NEWLINE;
}
