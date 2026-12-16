import { adminApi } from './adminApi.js';
import { requireElement, setFields } from './dom.js';
import { formatMoney, formatDateTime } from './formatters.js';
import { createKeyedRows } from './keyedRows.js';
import { createOrderDialog } from './orderDialog.js';
import { statusLabel, deliveryShortLabel, matchesOrderFilter, NO_VALUE } from './orderLabels.js';

const PENDING_STATUS = 'pendiente';

/**
 * Vista Pedidos: tabla con búsqueda y filtro de estado, detalle en un diálogo y contador de pendientes
 * en el menú lateral (opcional: si el HTML no trae `[data-admin-orders-pending]`, no se muestra).
 */
export function mountOrdersView(root, { toast, confirmAction, getCustomer }) {
  const view = requireElement(root, '[data-admin-view="pedidos"]');
  const search = requireElement(view, '[data-admin-orders-search]');
  const statusFilter = requireElement(view, '[data-admin-orders-status-filter]');
  const body = requireElement(view, '[data-admin-orders-body]');
  const template = requireElement(view, 'template[data-admin-order-row]');
  const emptyState = requireElement(view, '[data-admin-empty="pedidos"]');
  const pendingBadge = root.querySelector('[data-admin-orders-pending]');
  const pendingCount = pendingBadge?.querySelector('[data-admin-orders-pending-count]');

  let orders = new Map();

  const fillRow = (row, order) => {
    row.dataset.id = order.id;
    setFields(row, {
      id: order.id,
      date: formatDateTime(order.date),
      customer: order.customer,
      phone: order.phone || NO_VALUE,
      delivery: deliveryShortLabel(order.delivery),
      total: formatMoney(order.total),
      status: statusLabel(order.status),
    });
    requireElement(row, '[data-field="status"]').dataset.state = order.status;
    requireElement(row, '[data-action="order-view"]').setAttribute('aria-label', `Ver pedido ${order.id} de ${order.customer}`);
  };
  const table = createKeyedRows({ body, template, keyOf: (order) => order.id, fill: fillRow });

  const paintPending = () => {
    if (!pendingBadge || !pendingCount) return;
    const pending = [...orders.values()].filter((order) => order.status === PENDING_STATUS).length;
    pendingCount.textContent = String(pending);
    pendingBadge.hidden = pending === 0;
  };

  const repaint = () => {
    const visible = [...orders.values()].filter((order) => matchesOrderFilter(order, {
      query: search.value, status: statusFilter.value,
    }));
    table.sync(visible);
    emptyState.hidden = visible.length > 0;
    paintPending();
  };

  const upsert = (order) => {
    orders = new Map(orders).set(order.id, order);
    repaint();
  };

  const dialog = createOrderDialog(root, { toast, confirmAction, onChanged: upsert, getCustomer });

  body.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="order-view"]');
    const order = orders.get(button?.closest('[data-id]')?.dataset.id);
    if (order) dialog.open(order);
  });
  search.addEventListener('input', repaint);
  statusFilter.addEventListener('change', repaint);

  return {
    /** Pedidos conocidos (para el selector de Quejas). */
    list: () => [...orders.values()],

    /** Vuelve a pedir todos los pedidos (carga inicial, evento en vivo o reconexión). */
    async reload() {
      try {
        const items = await adminApi.orders();
        orders = new Map(items.map((order) => [order.id, order]));
        repaint();
        for (const order of items) dialog.sync(order);
      } catch (error) {
        console.error('No se pudieron cargar los pedidos:', error);
        toast(error.message, { error: true });
      }
    },
  };
}
