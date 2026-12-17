import { adminApi, LOGIN_PAGE } from './adminApi.js';
import { requireElement } from './dom.js';
import { createToaster } from './toasts.js';
import { createConfirmDialog } from './confirmDialog.js';
import { createPartsStore } from './partsStore.js';
import { createLiveStatusIndicator } from './liveStatus.js';
import { mountNavigation } from './navigation.js';
import { mountInventoryView } from './inventoryView.js';
import { mountMovementsView } from './movementsView.js';
import { mountVehiclesView } from './vehiclesView.js';
import { mountVehicleRequestsView } from './vehicleRequestsView.js';
import { mountOrdersView } from './ordersView.js';
import { mountPricesView } from './pricesView.js';
import { mountComplaintsView } from './complaintsView.js';
import { mountRequisitionView } from './requisitionView.js';
import { mountUsersView } from './usersView.js';
import { mountCustomersView } from './customersView.js';
import { mountPasswordDialog } from './passwordDialog.js';
import { applyRoleVisibility, roleLabel, ROLES } from './roles.js';
import { subscribeLive, onLiveStatus, LIVE_STATUS } from '../live.js';

const MOVEMENTS_REFRESH_DELAY_MS = 400;
const REQUISITION_HASH = '#requisa';
const COMPLAINTS_HASH = '#quejas';
const CUSTOMERS_HASH = '#clientes';
const VEHICLES_HASH = '#vehiculos';

/** Arranque del panel: sesión, datos iniciales, vistas y actualización en vivo. */
async function start() {
  const toast = createToaster(document);
  try {
    const session = await adminApi.me();
    requireElement(document, '[data-admin-user]').textContent = describeSession(session);
    await mountPanel(toast, session);
  } catch (error) {
    console.error('No se pudo iniciar el panel:', error);
    toast(`No se pudo iniciar el panel: ${error.message}`, { error: true });
  }
}

/** «Ana · Vendedor»; el Dueño integrado (cuyo nombre ya es su rol) se muestra solo como «Dueño». */
function describeSession({ displayName, role }) {
  const label = roleLabel(role);
  return displayName === label ? label : `${displayName} · ${label}`;
}

async function mountPanel(toast, session) {
  const { role } = session;
  const isOwner = role === ROLES.OWNER;
  const confirmAction = createConfirmDialog(document);
  const store = createPartsStore();

  // Menús y vistas que el rol no puede usar se ocultan; el servidor es quien realmente lo impide.
  applyRoleVisibility(document, role);
  mountNavigation(document, { role });
  requireElement(document, '[data-action="logout"]').addEventListener('click', logout);
  const { button: passwordButton } = mountPasswordDialog(document, { toast });
  passwordButton.hidden = session.builtIn; // el Dueño integrado cambia su contraseña con npm run admin:setup

  // El vendedor no recibe costos ni movimientos: pedirlos solo produciría errores 403.
  const [categories, parts] = await Promise.all([adminApi.categories(), adminApi.parts()]);
  const categoryNames = categories.map((category) => category.name);

  mountInventoryView(document, { store, categories: categoryNames, toast, confirmAction, role });
  if (isOwner) mountPricesView(document, { store, toast });
  const movements = isOwner ? mountMovementsView(document, { toast }) : null;
  const vehicles = mountVehiclesView(document, { toast, confirmAction });
  const vehicleRequests = mountVehicleRequestsView(document, { toast });
  let customers = null; // se crea después de Pedidos, que le da la lista de pedidos de cada cliente
  const orders = mountOrdersView(document, { toast, confirmAction, getCustomer: (id) => customers?.get(id) ?? null });
  customers = mountCustomersView(document, { toast, confirmAction, role, getOrders: orders.list });
  const complaints = mountComplaintsView(document, { toast, role, getOrders: orders.list });
  const requisition = mountRequisitionView(document, { toast, role });
  const users = isOwner ? mountUsersView(document, { toast, confirmAction, currentUserId: session.id }) : null;
  store.replaceAll(parts.items);

  const loaders = [vehicles, vehicleRequests, orders, complaints, requisition, customers, movements, users].filter(Boolean);
  await Promise.all(loaders.map((view) => view.reload()));
  customers.repaint(); // el número de pedidos de cada cliente depende de que Pedidos ya esté cargado

  const refreshOnShow = (hash, view) => window.addEventListener('hashchange', () => {
    if (location.hash === hash) view.reload();
  });
  refreshOnShow(COMPLAINTS_HASH, complaints);
  refreshOnShow(REQUISITION_HASH, requisition);
  refreshOnShow(CUSTOMERS_HASH, customers);
  refreshOnShow(VEHICLES_HASH, vehicleRequests);

  startLiveUpdates({ store, movements, vehicles, vehicleRequests, orders, customers, requisition, toast });
}

function startLiveUpdates({ store, movements, vehicles, vehicleRequests, orders, customers, requisition, toast }) {
  const paintStatus = createLiveStatusIndicator(document);
  let movementsTimer;
  const scheduleMovementsReload = () => {
    if (!movements) return;
    clearTimeout(movementsTimer);
    movementsTimer = setTimeout(movements.reload, MOVEMENTS_REFRESH_DELAY_MS);
  };
  // La requisa depende del stock: si se está viendo, se actualiza sola.
  const reloadRequisitionIfVisible = () => {
    if (location.hash === REQUISITION_HASH) requisition.reload();
  };

  const reloadCatalog = async () => {
    try {
      const { items } = await adminApi.parts();
      store.replaceAll(items);
      reloadRequisitionIfVisible();
    } catch (error) {
      console.error('No se pudo recargar el catálogo tras un cambio en vivo:', error);
      toast(error.message, { error: true });
    }
  };

  // El número de pedidos de cada cliente se recalcula cuando cambian los pedidos.
  const reloadOrders = async () => {
    await orders.reload();
    customers.repaint();
  };

  const HANDLERS = {
    'stock.changed': (data) => { store.applyStockEvent(data); scheduleMovementsReload(); reloadRequisitionIfVisible(); },
    'price.changed': (data) => store.applyPriceEvent(data),
    'catalog.changed': reloadCatalog,
    'usedVehicle.changed': () => vehicles.reload(),
    'order.changed': reloadOrders,
    'vehicleRequest.changed': () => vehicleRequests.reload(),
  };

  // Tras una caída, los eventos perdidos se recuperan recargando los datos al volver la conexión.
  // El "offline" inicial (antes de la primera conexión) no cuenta como caída: los datos acaban de cargarse.
  let hasBeenOnline = false;
  let needsResync = false;
  onLiveStatus((status) => {
    paintStatus(status);
    if (status === LIVE_STATUS.OFFLINE) {
      needsResync = hasBeenOnline;
      return;
    }
    hasBeenOnline = true;
    if (!needsResync) return;
    needsResync = false;
    reloadCatalog();
    vehicles.reload();
    vehicleRequests.reload();
    reloadOrders();
    customers.reload();
    scheduleMovementsReload();
  });
  subscribeLive(({ type, data }) => HANDLERS[type]?.(data));
}

async function logout() {
  try {
    await adminApi.logout();
  } catch (error) {
    console.error('No se pudo cerrar la sesión en el servidor:', error);
  }
  location.assign(LOGIN_PAGE);
}

start().catch((error) => console.error('El panel no pudo arrancar:', error));
