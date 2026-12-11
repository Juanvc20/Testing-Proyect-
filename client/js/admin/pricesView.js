import { adminApi } from './adminApi.js';
import { requireElement, setFields } from './dom.js';
import { createKeyedRows } from './keyedRows.js';
import { formatMoney, formatMargin } from './formatters.js';

const STATUS_RESET_MS = 3000;
const STATE = Object.freeze({ IDLE: 'idle', SAVING: 'saving', SAVED: 'saved', ERROR: 'error' });
const STATUS_TEXT = Object.freeze({ idle: '', saving: 'Guardando…', saved: 'Guardado' });
const PRICE_DECIMALS = 2;

/** Vista Precios: edición del precio por pieza con el margen recalculado mientras se escribe. */
export function mountPricesView(root, { store, toast }) {
  const view = requireElement(root, '[data-admin-view="precios"]');
  const body = requireElement(view, '[data-admin-prices-body]');
  const template = requireElement(view, 'template[data-admin-price-row]');
  const emptyState = requireElement(view, '[data-admin-empty="precios"]');
  const resetTimers = new Map();

  const inputOf = (row) => requireElement(row, '[data-admin-price-input]');
  const saveButtonOf = (row) => row.querySelector('[data-action="price-save"]');
  const statusOf = (row) => requireElement(row, '[data-admin-price-status]');

  const setStatus = (row, state, message = STATUS_TEXT[state]) => {
    const status = statusOf(row);
    status.dataset.state = state;
    status.textContent = message;
  };

  const showMargin = (row, part, price) => {
    setFields(row, { margin: formatMargin(price, part.cost) });
  };

  const fillRow = (row, part, isNew) => {
    row.dataset.sku = part.sku;
    setFields(row, { sku: part.sku, name: part.name, cost: formatMoney(part.cost) });
    const input = inputOf(row);
    // No pisar lo que el administrador está escribiendo.
    const isEditing = !isNew && (document.activeElement === input || input.dataset.dirty === 'true');
    if (!isEditing) input.value = part.price.toFixed(PRICE_DECIMALS);
    showMargin(row, part, isEditing ? Number(input.value) : part.price);
    input.setAttribute('aria-label', `Precio de venta de ${part.name}`);
    saveButtonOf(row)?.setAttribute('aria-label', `Guardar precio de ${part.name}`);
    if (isNew) setStatus(row, STATE.IDLE);
  };
  const table = createKeyedRows({ body, template, keyOf: (part) => part.sku, fill: fillRow });

  const repaint = () => {
    const parts = store.list();
    table.sync(parts);
    emptyState.hidden = parts.length > 0;
  };

  const save = async (row) => {
    const part = store.get(row.dataset.sku);
    const input = inputOf(row);
    const price = Number(input.value);
    const saveButton = saveButtonOf(row);
    if (!part || saveButton?.disabled) return; // ya se está guardando
    if (input.value.trim() === '' || !Number.isFinite(price)) {
      setStatus(row, STATE.ERROR, 'Escribe un precio válido');
      return;
    }
    clearTimeout(resetTimers.get(part.sku));
    setStatus(row, STATE.SAVING);
    if (saveButton) saveButton.disabled = true;
    try {
      const saved = await adminApi.changePrice(part.sku, price);
      input.dataset.dirty = 'false';
      store.upsert(saved);
      setStatus(row, STATE.SAVED);
      resetTimers.set(part.sku, setTimeout(() => setStatus(row, STATE.IDLE), STATUS_RESET_MS));
      toast(`Precio de ${saved.sku} actualizado a ${formatMoney(saved.price)}`);
    } catch (error) {
      console.error(`No se pudo guardar el precio de ${part.sku}:`, error);
      setStatus(row, STATE.ERROR, error.message);
    } finally {
      if (saveButton) saveButton.disabled = false;
    }
  };

  body.addEventListener('input', (event) => {
    if (!event.target.matches('[data-admin-price-input]')) return;
    const row = event.target.closest('[data-sku]');
    const part = store.get(row.dataset.sku);
    if (!part) return;
    event.target.dataset.dirty = 'true';
    showMargin(row, part, Number(event.target.value));
    setStatus(row, STATE.IDLE);
  });

  body.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="price-save"]');
    if (button) save(button.closest('[data-sku]'));
  });

  body.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !event.target.matches('[data-admin-price-input]')) return;
    event.preventDefault();
    save(event.target.closest('[data-sku]'));
  });

  store.subscribe(({ kind, part }) => {
    repaint();
    if (kind === 'price' && part) table.update(part);
  });
  repaint();
}
