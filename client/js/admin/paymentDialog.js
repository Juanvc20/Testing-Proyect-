import { adminApi } from './adminApi.js';
import { requireElement, showError, clearError, withBusyForm } from './dom.js';
import { formatMoney } from './formatters.js';

const DEFAULT_METHOD = 'efectivo';

/**
 * Diálogo «Registrar pago» (el pago se hizo fuera del sistema).
 * Devuelve `open(order)`; tras guardar llama a `onSaved(order)` con el pedido ya pagado.
 */
export function createPaymentDialog(root, { toast, onSaved }) {
  const dialog = requireElement(root, '[data-admin-payment-dialog]');
  const form = requireElement(dialog, '[data-admin-payment-form]');
  const summary = requireElement(dialog, '[data-admin-payment-summary]');
  const errorBox = requireElement(dialog, '[data-admin-form-error]');
  const closeButton = requireElement(dialog, '[data-action="dialog-close"]');
  const field = (name) => requireElement(form, `[name="${name}"]`);

  let orderId = null;

  const save = async () => {
    const data = Object.fromEntries(new FormData(form));
    const body = { method: data.method, reference: String(data.reference ?? '').trim() };
    const paid = await adminApi.registerOrderPayment(orderId, body);
    dialog.close();
    onSaved(paid);
    toast(`Pago del pedido ${paid.id} registrado`);
  };

  closeButton.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(errorBox);
    try {
      await withBusyForm(form, save);
    } catch (error) {
      console.error(`No se pudo registrar el pago del pedido ${orderId}:`, error);
      showError(errorBox, error.message);
    }
  });

  return {
    open(order) {
      orderId = order.id;
      form.reset();
      field('method').value = DEFAULT_METHOD;
      summary.textContent = `Pedido ${order.id} · ${formatMoney(order.total)} (se registra el total completo)`;
      clearError(errorBox);
      dialog.showModal();
      field('method').focus();
    },
  };
}
