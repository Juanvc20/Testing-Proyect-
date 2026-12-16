import { adminApi } from './adminApi.js';
import { requireElement, cloneFromTemplate, setFields, showError, clearError } from './dom.js';
import { formatMoney, formatDateTime } from './formatters.js';
import { createPaymentDialog } from './paymentDialog.js';
import {
  ACTIONS_BY_STATUS, statusLabel, deliveryLabel, methodLabel, telHref, NO_VALUE,
} from './orderLabels.js';

const NEXT_STATUS = Object.freeze({ 'order-ship': 'enviado', 'order-deliver': 'entregado', 'order-cancel': 'cancelado' });
const SUCCESS_TEXT = Object.freeze({ enviado: 'marcado como enviado', entregado: 'marcado como entregado', cancelado: 'cancelado' });

/** Texto de confirmación al cancelar: avisa de la devolución de stock y, si ya se pagó, del reembolso aparte. */
export function cancelMessage(order) {
  const units = order.lines.reduce((sum, line) => sum + line.quantity, 0);
  const stock = `Cancelar el pedido ${order.id} devuelve al inventario ${units} unidad${units === 1 ? '' : 'es'} (movimientos de entrada).`;
  const refund = order.payment
    ? ` El pedido ya está pagado (${formatMoney(order.payment.amount)}): el reembolso se hace aparte, el sistema no lo registra.`
    : '';
  return `${stock}${refund} Esta acción no se puede deshacer. ¿Continuar?`;
}

/**
 * Diálogo de detalle de un pedido: cliente, entrega, líneas, pago e historial, con las acciones válidas.
 * Devuelve `{ open(order), sync(order) }`; `sync` repinta si ese pedido está abierto (cambio en vivo).
 * Tras cada acción llama a `onChanged(order)`.
 */
export function createOrderDialog(root, { toast, confirmAction, onChanged, getCustomer = () => null }) {
  const dialog = requireElement(root, '[data-admin-order-dialog]');
  const title = requireElement(dialog, '[data-admin-order-title]');
  const statusPill = requireElement(dialog, '[data-admin-order-status]');
  const lineBody = requireElement(dialog, '[data-admin-order-lines]');
  const lineTemplate = requireElement(dialog, 'template[data-admin-order-line]');
  const historyList = requireElement(dialog, '[data-admin-order-history]');
  const historyTemplate = requireElement(dialog, 'template[data-admin-order-history-item]');
  const paymentBox = requireElement(dialog, '[data-admin-order-payment]');
  const errorBox = requireElement(dialog, '[data-admin-form-error]');
  const phoneCell = requireElement(dialog, '[data-admin-order-phone]');
  const accountCell = requireElement(dialog, '[data-admin-order-account]');
  const addressItem = requireElement(dialog, '[data-admin-order-address-item]');
  const closeButtons = [...dialog.querySelectorAll('[data-action="dialog-close"]')];
  const actionButtons = [...dialog.querySelectorAll('[data-action^="order-"]')];

  let current = null;

  const showPhone = (phone) => {
    phoneCell.replaceChildren();
    if (!phone) {
      phoneCell.textContent = NO_VALUE;
      return;
    }
    const link = document.createElement('a');
    link.href = telHref(phone);
    link.textContent = phone;
    phoneCell.append(link);
  };

  /** «correo · CL-0001» de la cuenta que hizo el pedido; los anteriores a las cuentas no tienen. */
  const accountText = (order) => {
    if (!order.customerId) return 'Sin cuenta (pedido anterior a las cuentas de cliente)';
    const customer = getCustomer(order.customerId);
    if (!customer) return order.customerId;
    return `${customer.email} · ${customer.id}${customer.active ? '' : ' (cuenta desactivada)'}`;
  };

  const paint = (order) => {
    current = order;
    title.textContent = `Pedido ${order.id}`;
    statusPill.textContent = statusLabel(order.status);
    statusPill.dataset.state = order.status;
    setFields(dialog, {
      date: formatDateTime(order.date),
      customer: order.customer,
      delivery: deliveryLabel(order.delivery),
      address: order.address,
      notes: order.notes || NO_VALUE,
      total: formatMoney(order.total),
    });
    showPhone(order.phone);
    accountCell.textContent = accountText(order);
    addressItem.hidden = !order.address;

    lineBody.replaceChildren(...order.lines.map((line) => {
      const row = cloneFromTemplate(lineTemplate);
      setFields(row, {
        name: line.name, sku: line.sku, quantity: `${line.quantity} × ${formatMoney(line.unitPrice)}`,
        subtotal: formatMoney(line.quantity * line.unitPrice),
      });
      return row;
    }));

    if (order.payment) {
      const { method, reference, amount, paidAt, actor } = order.payment;
      paymentBox.textContent = `${methodLabel(method)} · ${formatMoney(amount)} · ${formatDateTime(paidAt)} · ${actor}${reference ? ` · Ref. ${reference}` : ''}`;
    } else {
      paymentBox.textContent = order.status === 'cancelado' ? 'Sin pago registrado.' : 'Pendiente de pago.';
    }

    historyList.replaceChildren(...order.history.map((entry) => {
      const item = cloneFromTemplate(historyTemplate);
      setFields(item, { status: statusLabel(entry.status), at: formatDateTime(entry.at), actor: entry.actor });
      return item;
    }));
    if (!order.history.length) historyList.textContent = 'Pedido anterior al seguimiento de estados: se considera entregado.';

    const allowed = new Set(ACTIONS_BY_STATUS[order.status] ?? []);
    for (const button of actionButtons) button.hidden = !allowed.has(button.dataset.action);
  };

  const payment = createPaymentDialog(root, {
    toast,
    onSaved: (order) => { paint(order); onChanged(order); title.focus(); },
  });

  const changeStatus = async (action) => {
    const next = NEXT_STATUS[action];
    if (next === 'cancelado' && !(await confirmAction(cancelMessage(current)))) return;
    const updated = await adminApi.changeOrderStatus(current.id, next);
    paint(updated);
    onChanged(updated);
    toast(`Pedido ${updated.id} ${SUCCESS_TEXT[next]}`);
    title.focus();
  };

  const ACTIONS = {
    'order-pay': () => payment.open(current),
    'order-ship': changeStatus,
    'order-deliver': changeStatus,
    'order-cancel': changeStatus,
  };

  for (const button of closeButtons) button.addEventListener('click', () => dialog.close());
  for (const button of actionButtons) {
    button.addEventListener('click', async () => {
      const orderId = current.id;
      clearError(errorBox);
      try {
        await ACTIONS[button.dataset.action](button.dataset.action);
      } catch (error) {
        console.error(`Falló ${button.dataset.action} sobre ${orderId}:`, error);
        showError(errorBox, error.message); // el aviso (toast) queda tapado por el diálogo modal
      }
    });
  }

  return {
    open(order) {
      clearError(errorBox);
      paint(order);
      dialog.showModal();
      title.focus();
    },
    sync(order) {
      if (dialog.open && current?.id === order.id) paint(order);
    },
  };
}
