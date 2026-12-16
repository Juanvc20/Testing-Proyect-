import { adminApi } from './adminApi.js';
import { requireElement, setFields } from './dom.js';
import { formatMoney, formatDateTime } from './formatters.js';
import { createKeyedRows } from './keyedRows.js';
import { createFormDialog } from './formDialog.js';
import { applyRoleVisibility, ROLES } from './roles.js';
import { NO_VALUE } from './orderLabels.js';

const PENDING_REQUEST = 'Pendiente';
const ORDERED_REQUEST = 'Pedida';

/** Importe para mostrar: «—» si el servidor lo redactó (vendedor) o no viene. */
export const moneyOrDash = (value) => (Number.isFinite(value) ? formatMoney(value) : NO_VALUE);

/** Subtotal de compra de una línea; «—» si no hay costo unitario (redactado para el vendedor). */
export const purchaseSubtotal = (line) => (Number.isFinite(line.unitCost) ? formatMoney(line.quantity * line.unitCost) : NO_VALUE);

/** Resumen de la requisa. El costo de compra solo aparece si el servidor lo envió (Dueño). */
export function summarizeRequisition(requisition) {
  const { lines, totals } = requisition;
  const parts = [`${lines.length} líneas`, `${totals.units} unidades a pedir`];
  if (Number.isFinite(totals.purchaseTotal)) parts.push(`costo de compra ${formatMoney(totals.purchaseTotal)}`);
  parts.push(`venta potencial ${formatMoney(totals.potentialSales)}`);
  return parts.join(' · ');
}

const lineKey = (line) => line.partSku ?? line.requestId;

/** Vista Requisa: requisa del día (almacén + clientes), solicitudes de clientes y alta de solicitudes. */
export function mountRequisitionView(root, { toast, role = ROLES.OWNER }) {
  const view = requireElement(root, '[data-admin-view="requisa"]');
  const linesBody = requireElement(view, '[data-admin-requisition-body]');
  const linesTemplate = requireElement(view, 'template[data-admin-requisition-row]');
  const requestsBody = requireElement(view, '[data-admin-requests-body]');
  const requestsTemplate = requireElement(view, 'template[data-admin-request-row]');
  const linesEmpty = requireElement(view, '[data-admin-empty="requisa"]');
  const requestsEmpty = requireElement(view, '[data-admin-empty="solicitudes"]');
  const summary = requireElement(view, '[data-admin-requisition-summary]');
  const code = requireElement(view, '[data-admin-requisition-code]');
  const newButton = requireElement(view, '[data-action="request-new"]');

  let requests = new Map();

  const lines = createKeyedRows({
    body: linesBody,
    template: linesTemplate,
    keyOf: lineKey,
    fill: (row, line) => {
      setFields(row, {
        name: `${line.name} · ${line.fitment}`,
        reason: `${line.reason} (${line.detail})`,
        quantity: line.quantity,
        unitCost: moneyOrDash(line.unitCost),
        unitPrice: moneyOrDash(line.unitPrice),
        subtotal: purchaseSubtotal(line),
        supplier: line.supplier ?? NO_VALUE,
        priority: line.priority,
      });
      applyRoleVisibility(row, role);
    },
  });

  const requestRows = createKeyedRows({
    body: requestsBody,
    template: requestsTemplate,
    keyOf: (request) => request.id,
    fill: (row, request) => {
      row.dataset.id = request.id;
      setFields(row, {
        id: request.id, name: request.name, vehicle: request.vehicle, quantity: request.quantity,
        priority: request.priority, status: request.status,
      });
      const button = requireElement(row, '[data-action="request-ordered"]');
      button.hidden = request.status !== PENDING_REQUEST;
      button.setAttribute('aria-label', `Marcar pedida la solicitud ${request.id} (${request.name})`);
    },
  });

  const paintRequests = () => {
    const items = [...requests.values()].sort((a, b) => b.id.localeCompare(a.id));
    requestRows.sync(items);
    requestsEmpty.hidden = items.length > 0;
  };

  const load = async () => {
    const [requisition, requestList] = await Promise.all([adminApi.requisition(), adminApi.requisitionRequests()]);
    lines.sync(requisition.lines);
    linesEmpty.hidden = requisition.lines.length > 0;
    summary.textContent = summarizeRequisition(requisition);
    code.textContent = `${requisition.code} · ${formatDateTime(requisition.date)}`;
    requests = new Map(requestList.map((request) => [request.id, request]));
    paintRequests();
  };

  const reload = async () => {
    try {
      await load();
    } catch (error) {
      console.error('No se pudo cargar la requisa:', error);
      toast(error.message, { error: true });
    }
  };

  const dialog = createFormDialog(root, {
    dialogSelector: '[data-admin-request-dialog]',
    formSelector: '[data-admin-request-form]',
    focusField: 'name',
    submit: async (values) => {
      const input = {
        name: values.name.trim(), vehicle: values.vehicle.trim(), quantity: Number(values.quantity),
        priority: values.priority, estimatedPrice: Number(values.estimatedPrice ?? 0),
      };
      // Costo y proveedor solo los indica el Dueño; al vendedor el servidor se los rechazaría.
      if (role === ROLES.OWNER) Object.assign(input, { estimatedCost: Number(values.estimatedCost ?? 0), supplier: (values.supplier ?? '').trim() });
      const created = await adminApi.createRequisitionRequest(input);
      toast(`${created.name} añadida a la requisa (${created.id})`);
      await load();
    },
  });

  newButton.addEventListener('click', () => dialog.open());

  requestsBody.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action="request-ordered"]');
    const id = button?.closest('[data-id]')?.dataset.id;
    if (!id) return;
    try {
      await adminApi.changeRequestStatus(id, ORDERED_REQUEST);
      toast(`Solicitud ${id} marcada como pedida`);
      await load();
    } catch (error) {
      console.error(`No se pudo marcar pedida la solicitud ${id}:`, error);
      toast(error.message, { error: true });
    }
  });

  return { reload };
}
