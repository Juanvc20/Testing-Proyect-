import { adminApi } from './adminApi.js';
import { requireElement, setFields } from './dom.js';
import { formatMoney, formatDateTime } from './formatters.js';
import { createKeyedRows } from './keyedRows.js';
import { createFormDialog } from './formDialog.js';
import { applyRoleVisibility, ROLES } from './roles.js';
import { NO_VALUE } from './orderLabels.js';

const RESOLVED_STATUS = 'Resuelta';

/** Costo de la solución para mostrar: «—» si el servidor lo redactó (vendedor) o no viene. */
export const costText = (value) => (Number.isFinite(value) ? formatMoney(value) : NO_VALUE);

/** Texto del resumen de quejas. El costo pendiente solo se agrega si el servidor lo envió (Dueño). */
export function summarizeComplaints(items) {
  const open = items.filter((complaint) => complaint.status !== RESOLVED_STATUS);
  const base = `${open.length} abiertas de ${items.length} registradas`;
  const costs = open.map((complaint) => complaint.resolutionCost);
  if (!costs.every(Number.isFinite)) return base;
  return `${base} · costo pendiente ${formatMoney(costs.reduce((sum, cost) => sum + cost, 0))}`;
}

/**
 * Vista Quejas: lista con estado editable, monto del pedido y (solo Dueño) costo de la solución,
 * más el diálogo para abrir una queja. `getOrders()` da los pedidos para el selector.
 */
export function mountComplaintsView(root, { toast, role = ROLES.OWNER, getOrders }) {
  const view = requireElement(root, '[data-admin-view="quejas"]');
  const body = requireElement(view, '[data-admin-complaints-body]');
  const template = requireElement(view, 'template[data-admin-complaint-row]');
  const emptyState = requireElement(view, '[data-admin-empty="quejas"]');
  const summary = requireElement(view, '[data-admin-complaints-summary]');
  const newButton = requireElement(view, '[data-action="complaint-new"]');

  let complaints = new Map();

  const fillRow = (row, complaint) => {
    row.dataset.id = complaint.id;
    setFields(row, {
      id: complaint.id,
      orderId: complaint.orderId,
      orderAmount: formatMoney(complaint.orderAmount),
      detail: complaint.detail,
      action: complaint.action || NO_VALUE,
      resolutionCost: costText(complaint.resolutionCost),
    });
    const select = requireElement(row, '[data-admin-complaint-status]');
    select.value = complaint.status;
    select.setAttribute('aria-label', `Estado de la queja ${complaint.id}`);
    applyRoleVisibility(row, role);
  };
  const table = createKeyedRows({ body, template, keyOf: (complaint) => complaint.id, fill: fillRow });

  const repaint = () => {
    // Los tickets más nuevos primero, como los ordena el servidor.
    const items = [...complaints.values()].sort((a, b) => b.id.localeCompare(a.id));
    table.sync(items);
    emptyState.hidden = items.length > 0;
    summary.textContent = items.length ? summarizeComplaints(items) : '';
  };

  const upsert = (complaint) => {
    complaints = new Map(complaints).set(complaint.id, complaint);
    repaint();
  };

  const dialog = createFormDialog(root, {
    dialogSelector: '[data-admin-complaint-dialog]',
    formSelector: '[data-admin-complaint-form]',
    focusField: 'orderId',
    submit: async (values) => {
      const input = { orderId: values.orderId, detail: values.detail.trim(), action: (values.action ?? '').trim() };
      // El costo de la solución solo lo indica el Dueño: al vendedor el servidor se lo rechazaría.
      if (role === ROLES.OWNER) input.resolutionCost = Number(values.resolutionCost ?? 0);
      const created = await adminApi.createComplaint(input);
      upsert(created);
      toast(`Queja ${created.id} abierta`);
    },
  });

  newButton.addEventListener('click', () => {
    dialog.open((form) => {
      const select = form.elements.orderId;
      select.replaceChildren(...getOrders().map((order) => new Option(`${order.id} · ${order.customer} · ${formatMoney(order.total)}`, order.id)));
    });
  });

  body.addEventListener('change', async (event) => {
    const select = event.target.closest('[data-admin-complaint-status]');
    const id = select?.closest('[data-id]')?.dataset.id;
    const complaint = id ? complaints.get(id) : null;
    if (!select || !complaint) return;
    try {
      const updated = await adminApi.changeComplaintStatus(id, select.value);
      upsert({ ...complaint, ...updated });
      toast(`${id}: ${updated.status}`);
    } catch (error) {
      select.value = complaint.status; // el servidor rechazó el cambio: se vuelve al estado anterior
      console.error(`No se pudo cambiar el estado de la queja ${id}:`, error);
      toast(error.message, { error: true });
    }
  });

  return {
    async reload() {
      try {
        const { items } = await adminApi.complaints();
        complaints = new Map(items.map((complaint) => [complaint.id, complaint]));
        repaint();
      } catch (error) {
        console.error('No se pudieron cargar las quejas:', error);
        toast(error.message, { error: true });
      }
    },
  };
}
