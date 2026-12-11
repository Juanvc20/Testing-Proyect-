import { cloneFromTemplate, flashRow } from './dom.js';

/**
 * Tabla con una fila por clave. Al sincronizar reutiliza las filas existentes (no pierde foco
 * ni lo que el usuario esté escribiendo), crea las nuevas, quita las que sobran y respeta el orden.
 *
 * @param {{ body: HTMLElement, template: HTMLTemplateElement, keyOf: (item) => string,
 *           fill: (row: HTMLElement, item, isNew: boolean) => void }} options
 */
export function createKeyedRows({ body, template, keyOf, fill }) {
  const rows = new Map();

  const rowFor = (item) => {
    const key = keyOf(item);
    const existing = rows.get(key);
    if (existing) {
      fill(existing, item, false);
      return existing;
    }
    const row = cloneFromTemplate(template);
    row.dataset.key = key;
    fill(row, item, true);
    rows.set(key, row);
    return row;
  };

  return {
    /** Deja la tabla mostrando exactamente `items`, en ese orden. */
    sync(items) {
      const wanted = items.map(rowFor);
      const keep = new Set(wanted);
      for (const [key, row] of rows) {
        if (keep.has(row)) continue;
        row.remove();
        rows.delete(key);
      }
      const inPlace = wanted.length === body.children.length && wanted.every((row, i) => body.children[i] === row);
      if (!inPlace) body.replaceChildren(...wanted);
    },

    /** Actualiza una sola fila ya presente y la resalta. */
    update(item) {
      const row = rows.get(keyOf(item));
      if (!row) return;
      fill(row, item, false);
      flashRow(row);
    },

    rowOf: (key) => rows.get(key) ?? null,
  };
}
