import { adminApi } from './adminApi.js';
import { requireElement, cloneFromTemplate, setFields } from './dom.js';
import { formatDateTime, formatMoney } from './formatters.js';
import { createKeyedRows } from './keyedRows.js';
import { createFormDialog } from './formDialog.js';
import { ROLES } from './roles.js';
import { NO_VALUE, statusLabel, telHref } from './orderLabels.js';

/** ¿El cliente pasa el buscador (nombre, correo o teléfono)? Función pura. */
export function matchesCustomerQuery(customer, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const text = [customer.name, customer.email, customer.phone].some((value) => String(value ?? '').toLowerCase().includes(needle));
  const needleDigits = needle.replace(/\D/g, '');
  const looksLikePhone = /^[\d\s+\-()]+$/.test(needle) && needleDigits.length > 0;
  return text || (looksLikePhone && String(customer.phone ?? '').replace(/\D/g, '').includes(needleDigits));
}

/**
 * Vista Clientes. El Dueño ve, busca, consulta los pedidos de cada cliente, activa o desactiva y restablece
 * contraseñas; el vendedor solo lee la lista (necesita los datos de contacto) y no ve acciones.
 * `getOrders()` devuelve los pedidos ya cargados en la vista Pedidos (cada uno trae `customerId`).
 */
export function mountCustomersView(root, { toast, confirmAction, role, getOrders }) {
  const isOwner = role === ROLES.OWNER;
  const view = requireElement(root, '[data-admin-view="clientes"]');
  const search = requireElement(view, '[data-admin-customers-search]');
  const body = requireElement(view, '[data-admin-customers-body]');
  const template = requireElement(view, 'template[data-admin-customer-row]');
  const emptyState = requireElement(view, '[data-admin-empty="clientes"]');
  requireElement(view, '[data-admin-customers-readonly]').hidden = isOwner;

  let customers = new Map();

  const orderCount = (customer) => getOrders().filter((order) => order.customerId === customer.id).length;

  const fillRow = (row, customer) => {
    row.dataset.id = customer.id;
    setFields(row, {
      name: customer.name,
      email: customer.email,
      phone: customer.phone,
      orders: orderCount(customer),
      status: customer.active ? 'Activo' : 'Inactivo',
      lastLoginAt: customer.lastLoginAt ? formatDateTime(customer.lastLoginAt) : NO_VALUE,
    });
    requireElement(row, '[data-field="status"]').dataset.state = customer.active ? 'activo' : 'inactivo';

    const actions = requireElement(row, '[data-admin-customer-actions]');
    actions.hidden = !isOwner; // el vendedor solo lee
    if (!isOwner) return;
    requireElement(row, '[data-action="customer-orders"]').setAttribute('aria-label', `Ver los pedidos de ${customer.name}`);
    const toggle = requireElement(row, '[data-action="customer-toggle"]');
    toggle.textContent = customer.active ? 'Desactivar' : 'Activar';
    toggle.setAttribute('aria-label', `${toggle.textContent} la cuenta de ${customer.name}`);
    requireElement(row, '[data-action="customer-reset"]').setAttribute('aria-label', `Restablecer la contraseña de ${customer.name}`);
  };
  const table = createKeyedRows({ body, template, keyOf: (customer) => customer.id, fill: fillRow });

  const repaint = () => {
    const visible = [...customers.values()].filter((customer) => matchesCustomerQuery(customer, search.value));
    table.sync(visible);
    emptyState.hidden = visible.length > 0;
  };

  const upsert = (customer) => {
    customers = new Map(customers).set(customer.id, customer);
    repaint();
  };

  // ---- Pedidos del cliente (solo Dueño) ----
  const ordersDialog = requireElement(root, '[data-admin-customer-dialog]');
  const dialogTitle = requireElement(ordersDialog, '[data-admin-customer-title]');
  const dialogStatus = requireElement(ordersDialog, '[data-admin-customer-status]');
  const dialogPhone = requireElement(ordersDialog, '[data-admin-customer-phone]');
  const dialogOrders = requireElement(ordersDialog, '[data-admin-customer-orders]');
  const dialogOrderTemplate = requireElement(ordersDialog, 'template[data-admin-customer-order]');
  const noOrders = requireElement(ordersDialog, '[data-admin-customer-no-orders]');
  for (const button of ordersDialog.querySelectorAll('[data-action="dialog-close"]')) {
    button.addEventListener('click', () => ordersDialog.close());
  }

  const openOrders = (customer) => {
    dialogTitle.textContent = customer.name;
    dialogStatus.textContent = customer.active ? 'Activo' : 'Inactivo';
    dialogStatus.dataset.state = customer.active ? 'activo' : 'inactivo';
    setFields(ordersDialog, {
      id: customer.id,
      email: customer.email,
      createdAt: formatDateTime(customer.createdAt),
      lastLoginAt: customer.lastLoginAt ? formatDateTime(customer.lastLoginAt) : NO_VALUE,
    });
    dialogPhone.replaceChildren();
    const phone = document.createElement('a');
    phone.href = telHref(customer.phone);
    phone.textContent = customer.phone;
    dialogPhone.append(phone);

    const orders = getOrders()
      .filter((order) => order.customerId === customer.id)
      .sort((a, b) => b.date.localeCompare(a.date));
    dialogOrders.replaceChildren(...orders.map((order) => {
      const row = cloneFromTemplate(dialogOrderTemplate);
      setFields(row, { id: order.id, date: formatDateTime(order.date), total: formatMoney(order.total), status: statusLabel(order.status) });
      requireElement(row, '[data-field="status"]').dataset.state = order.status;
      return row;
    }));
    noOrders.hidden = orders.length > 0;
    ordersDialog.showModal();
    dialogTitle.focus();
  };

  // ---- Restablecer contraseña (solo Dueño) ----
  let resetting = null;
  const summary = requireElement(root, '[data-admin-customer-reset-summary]');
  const resetDialog = createFormDialog(root, {
    dialogSelector: '[data-admin-customer-reset-dialog]',
    formSelector: '[data-admin-customer-reset-form]',
    focusField: 'password',
    submit: async (values) => {
      const updated = await adminApi.updateCustomer(resetting.id, { password: values.password });
      upsert(updated);
      toast(`Contraseña de ${updated.name} restablecida; sus sesiones se cerraron`);
    },
  });

  const ACTIONS = {
    'customer-orders': openOrders,
    'customer-toggle': async (customer) => {
      if (customer.active) {
        const confirmed = await confirmAction(`¿Desactivar la cuenta de ${customer.name}? Sus sesiones abiertas se cierran de inmediato y no podrá entrar ni comprar.`);
        if (!confirmed) return;
      }
      const updated = await adminApi.updateCustomer(customer.id, { active: !customer.active });
      upsert(updated);
      toast(`Cuenta de ${updated.name} ${updated.active ? 'activada' : 'desactivada'}`);
    },
    'customer-reset': (customer) => {
      resetting = customer;
      summary.textContent = `${customer.name} · ${customer.email}`;
      resetDialog.open();
    },
  };

  body.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    const handler = button && ACTIONS[button.dataset.action];
    const customer = customers.get(button?.closest('[data-id]')?.dataset.id);
    if (!handler || !customer || !isOwner) return;
    try {
      await handler(customer);
    } catch (error) {
      console.error(`Falló ${button.dataset.action} sobre ${customer.id}:`, error);
      toast(error.message, { error: true });
    }
  });
  search.addEventListener('input', repaint);

  return {
    /** Cliente conocido por su id (para mostrar la cuenta en el detalle de un pedido). */
    get: (id) => customers.get(id) ?? null,

    /** Vuelve a dibujar con lo ya cargado (p. ej. cambió el número de pedidos). */
    repaint,

    async reload() {
      try {
        const { items } = await adminApi.customers();
        customers = new Map(items.map((customer) => [customer.id, customer]));
        repaint();
      } catch (error) {
        console.error('No se pudieron cargar los clientes:', error);
        toast(error.message, { error: true });
      }
    },
  };
}
