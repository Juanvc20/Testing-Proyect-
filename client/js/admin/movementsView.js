import { adminApi } from './adminApi.js';
import { requireElement, setFields } from './dom.js';
import { createKeyedRows } from './keyedRows.js';
import { formatDateTime, formatDelta } from './formatters.js';

const FILTER_DEBOUNCE_MS = 300;
const MOVEMENTS_LIMIT = 200;
const MOVEMENT_REASONS = Object.freeze(['entrada', 'salida', 'ajuste', 'alta', 'baja', 'venta']);

/** Vista Movimientos: historial de stock, más reciente primero, filtrable por SKU y motivo. */
export function mountMovementsView(root, { toast }) {
  const view = requireElement(root, '[data-admin-view="movimientos"]');
  const skuFilter = requireElement(view, '[data-admin-movements-sku]');
  const reasonFilter = requireElement(view, '[data-admin-movements-reason]');
  const body = requireElement(view, '[data-admin-movements-body]');
  const template = requireElement(view, 'template[data-admin-movement-row]');
  const emptyState = requireElement(view, '[data-admin-empty="movimientos"]');

  fillReasons(reasonFilter);

  const table = createKeyedRows({
    body,
    template,
    keyOf: (movement) => movement.id,
    fill: (row, movement) => {
      setFields(row, {
        at: formatDateTime(movement.at),
        sku: movement.sku,
        reason: movement.reason,
        delta: formatDelta(movement.delta),
        stockAfter: movement.stockAfter,
        actor: movement.actor,
        note: movement.note,
      });
      markDelta(row, movement.delta);
    },
  });

  let loadToken = 0;
  async function load() {
    const token = ++loadToken;
    const movements = await adminApi.movements({
      sku: skuFilter.value.trim(), reason: reasonFilter.value, limit: MOVEMENTS_LIMIT,
    });
    if (token !== loadToken) return; // llegó una consulta más nueva
    table.sync(movements);
    emptyState.hidden = movements.length > 0;
  }

  const loadReportingErrors = () => load().catch((error) => {
    console.error('No se pudieron cargar los movimientos:', error);
    toast(error.message, { error: true });
  });

  let debounceTimer;
  skuFilter.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(loadReportingErrors, FILTER_DEBOUNCE_MS);
  });
  reasonFilter.addEventListener('change', loadReportingErrors);

  return { reload: loadReportingErrors };
}

/** Marca la celda de variación como entrada (positiva) o salida (negativa) para darle estilo. */
function markDelta(row, delta) {
  const cell = row.querySelector('[data-field="delta"]');
  if (!cell) return;
  cell.classList.toggle('celda--positiva', delta > 0);
  cell.classList.toggle('celda--negativa', delta < 0);
}

/** Añade las opciones de motivo si el HTML no las trae (la opción vacía significa "todos"). */
function fillReasons(select) {
  const hasReasons = [...select.options].some((option) => option.value !== '');
  if (hasReasons) return;
  if (![...select.options].some((option) => option.value === '')) select.append(new Option('Todos los motivos', ''));
  select.append(...MOVEMENT_REASONS.map((reason) => new Option(reason, reason)));
}
