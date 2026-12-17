import { adminApi } from './adminApi.js';
import { requireElement, setFields } from './dom.js';
import { formatDateTime } from './formatters.js';
import { createKeyedRows } from './keyedRows.js';
import {
  NEW_REQUEST_STATUS, requestStatusLabel, selectableStatuses, NEXT_REQUEST_STATUSES, telHref,
} from './vehicleRequestsLabels.js';

const NO_VALUE = '—';

/**
 * Solicitudes de compra de vehículos (dentro de la vista Vehículos): tabla con filtro de estado, contacto del cliente,
 * selector para avanzar el estado y contador de nuevas en el menú lateral (opcional: si el HTML no trae
 * `[data-admin-vehicle-requests-pending]`, no se muestra).
 */
export function mountVehicleRequestsView(root, { toast }) {
  const section = requireElement(root, '[data-admin-vehicle-requests]');
  const statusFilter = requireElement(section, '[data-admin-vehicle-requests-status-filter]');
  const body = requireElement(section, '[data-admin-vehicle-requests-body]');
  const template = requireElement(section, 'template[data-admin-vehicle-request-row]');
  const emptyState = requireElement(section, '[data-admin-empty="solicitudes"]');
  const badge = root.querySelector('[data-admin-vehicle-requests-pending]');
  const badgeCount = badge?.querySelector('[data-admin-vehicle-requests-pending-count]');

  let requests = new Map();

  /** Las opciones del selector se rehacen solo cuando cambia el estado: así no se pisa un selector abierto. */
  const paintSelect = (select, request) => {
    if (select.dataset.painted !== request.status) {
      select.replaceChildren(...selectableStatuses(request.status).map((status) => new Option(requestStatusLabel(status), status)));
      select.dataset.painted = request.status;
    }
    select.value = request.status;
    select.disabled = NEXT_REQUEST_STATUSES[request.status]?.length === 0;
  };

  const fillRow = (row, request) => {
    const vehicle = `${request.vehicle.brand} ${request.vehicle.model} ${request.vehicle.year}`;
    row.dataset.id = request.id;
    setFields(row, {
      vehicle, sku: request.sku, customer: request.customer.name, date: formatDateTime(request.createdAt), message: request.message || NO_VALUE,
    });
    const email = requireElement(row, '[data-admin-vehicle-request-email]');
    email.textContent = request.customer.email || NO_VALUE;
    if (request.customer.email) email.href = `mailto:${request.customer.email}`; else email.removeAttribute('href');
    const phone = requireElement(row, '[data-admin-vehicle-request-phone]');
    phone.textContent = request.customer.phone || NO_VALUE;
    if (request.customer.phone) phone.href = telHref(request.customer.phone); else phone.removeAttribute('href');
    const select = requireElement(row, '[data-admin-vehicle-request-status]');
    paintSelect(select, request);
    select.setAttribute('aria-label', `Estado de la solicitud ${request.id} de ${request.customer.name} por ${vehicle}`);
  };
  const table = createKeyedRows({ body, template, keyOf: (request) => request.id, fill: fillRow });

  const paintPending = () => {
    if (!badge || !badgeCount) return;
    const fresh = [...requests.values()].filter((request) => request.status === NEW_REQUEST_STATUS).length;
    badgeCount.textContent = String(fresh);
    badge.hidden = fresh === 0;
  };

  const repaint = () => {
    const visible = [...requests.values()].filter((request) => !statusFilter.value || request.status === statusFilter.value);
    table.sync(visible);
    emptyState.hidden = visible.length > 0;
    paintPending();
  };

  body.addEventListener('change', async (event) => {
    const select = event.target.closest('[data-admin-vehicle-request-status]');
    const id = select?.closest('[data-id]')?.dataset.id;
    const request = id ? requests.get(id) : null;
    if (!select || !request) return;
    try {
      const updated = await adminApi.changeVehicleRequestStatus(id, select.value);
      requests = new Map(requests).set(id, updated);
      repaint();
      toast(`Solicitud ${id}: ${requestStatusLabel(updated.status)}`);
    } catch (error) {
      console.error(`No se pudo cambiar el estado de la solicitud ${id}:`, error);
      select.value = request.status; // el servidor rechazó el cambio: se vuelve al estado anterior
      toast(error.message, { error: true });
    }
  });
  statusFilter.addEventListener('change', repaint);

  return {
    /** Vuelve a pedir todas las solicitudes (carga inicial, evento en vivo, reconexión o al abrir la vista). */
    async reload() {
      try {
        const { items } = await adminApi.vehicleRequests();
        requests = new Map(items.map((request) => [request.id, request]));
        repaint();
      } catch (error) {
        console.error('No se pudieron cargar las solicitudes de compra:', error);
        toast(error.message, { error: true });
      }
    },
  };
}
