import { adminApi } from './adminApi.js';
import { requireElement, showError, clearError, withBusyForm } from './dom.js';

const DIRECTION = Object.freeze({ IN: 'in', OUT: 'out' });
const REASON = Object.freeze({ ENTRY: 'entrada', EXIT: 'salida', ADJUSTMENT: 'ajuste' });

/** Delta con signo según la dirección elegida y la cantidad. Función pura. */
export function stockDelta(direction, quantity) {
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error('La cantidad debe ser un entero mayor que 0');
  return direction === DIRECTION.OUT ? -quantity : quantity;
}

/** Motivo coherente con la dirección: "ajuste" se respeta, entrada y salida siguen a la dirección. */
export function reasonForDirection(direction, currentReason) {
  if (currentReason === REASON.ADJUSTMENT) return currentReason;
  return direction === DIRECTION.OUT ? REASON.EXIT : REASON.ENTRY;
}

/**
 * Diálogo de entrada, salida o ajuste de stock de una pieza.
 * Devuelve `{ open(part) }`; tras guardar llama a `onSaved({ part, movement })`.
 */
export function createStockDialog(root, { store, toast, onSaved }) {
  const dialog = requireElement(root, '[data-admin-stock-dialog]');
  const form = requireElement(dialog, '[data-admin-stock-form]');
  const title = requireElement(dialog, '[data-admin-stock-title]');
  const current = requireElement(dialog, '[data-admin-stock-current]');
  const errorBox = requireElement(dialog, '[data-admin-form-error]');
  const closeButton = requireElement(dialog, '[data-action="dialog-close"]');
  const skuInput = requireElement(form, '[name="sku"]');
  const quantityInput = requireElement(form, '[name="quantity"]');
  const reasonSelect = requireElement(form, '[name="reason"]');
  const noteInput = requireElement(form, '[name="note"]');
  const directionRadios = [...form.querySelectorAll('[name="direction"]')];
  if (directionRadios.length === 0) throw new Error('Falta en el HTML el campo [name="direction"]');

  const selectedDirection = () => directionRadios.find((radio) => radio.checked)?.value ?? DIRECTION.IN;
  const selectDirection = (value) => directionRadios.forEach((radio) => { radio.checked = radio.value === value; });

  for (const radio of directionRadios) {
    radio.addEventListener('change', () => { reasonSelect.value = reasonForDirection(selectedDirection(), reasonSelect.value); });
  }
  reasonSelect.addEventListener('change', () => {
    if (reasonSelect.value === REASON.ENTRY) selectDirection(DIRECTION.IN);
    if (reasonSelect.value === REASON.EXIT) selectDirection(DIRECTION.OUT);
  });

  const save = async () => {
    const delta = stockDelta(selectedDirection(), Number(quantityInput.value));
    const result = await adminApi.adjustStock(skuInput.value, { delta, reason: reasonSelect.value, note: noteInput.value });
    dialog.close();
    onSaved(result);
    toast(`Stock de ${result.part.name}: ${result.part.stock} unidades`);
  };

  // Si el stock cambia en vivo con el diálogo abierto, "stock actual" se mantiene al día.
  store.subscribe(() => {
    const part = dialog.open ? store.get(skuInput.value) : null;
    if (part) current.textContent = String(part.stock);
  });

  closeButton.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(errorBox);
    try {
      await withBusyForm(form, save);
    } catch (error) {
      console.error(`No se pudo mover el stock de ${skuInput.value}:`, error);
      showError(errorBox, error.message);
    }
  });

  return {
    open(part) {
      form.reset();
      skuInput.value = part.sku;
      title.textContent = part.name;
      current.textContent = String(part.stock);
      selectDirection(DIRECTION.IN);
      reasonSelect.value = REASON.ENTRY;
      clearError(errorBox);
      dialog.showModal();
      quantityInput.focus();
    },
  };
}
