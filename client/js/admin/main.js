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
import { mountOrdersView } from './ordersView.js';
import { mountPricesView } from './pricesView.js';
import { subscribeLive, onLiveStatus, LIVE_STATUS } from '../live.js';

const MOVEMENTS_REFRESH_DELAY_MS = 400;

/** Arranque del panel: sesión, datos iniciales, vistas y actualización en vivo. */
async function start() {
  const toast = createToaster(document);
  try {
    const session = await adminApi.me();
    requireElement(document, '[data-admin-user]').textContent = session.email;
    await mountPanel(toast);
  } catch (error) {
    console.error('No se pudo iniciar el panel:', error);
    toast(`No se pudo iniciar el panel: ${error.message}`, { error: true });
  }
}

async function mountPanel(toast) {
  const confirmAction = createConfirmDialog(document);
  const store = createPartsStore();

  mountNavigation(document);
  requireElement(document, '[data-action="logout"]').addEventListener('click', logout);

  const [categories, parts] = await Promise.all([adminApi.categories(), adminApi.parts()]);
  const categoryNames = categories.map((category) => category.name);

  mountInventoryView(document, { store, categories: categoryNames, toast, confirmAction });
  mountPricesView(document, { store, toast });
  const movements = mountMovementsView(document, { toast });
  const vehicles = mountVehiclesView(document, { toast, confirmAction });
  const orders = mountOrdersView(document, { toast, confirmAction });
  store.replaceAll(parts.items);
  await Promise.all([movements.reload(), vehicles.reload(), orders.reload()]);

  startLiveUpdates({ store, movements, vehicles, orders, toast });
}

function startLiveUpdates({ store, movements, vehicles, orders, toast }) {
  const paintStatus = createLiveStatusIndicator(document);
  let movementsTimer;
  const scheduleMovementsReload = () => {
    clearTimeout(movementsTimer);
    movementsTimer = setTimeout(movements.reload, MOVEMENTS_REFRESH_DELAY_MS);
  };

  const reloadCatalog = async () => {
    try {
      const { items } = await adminApi.parts();
      store.replaceAll(items);
    } catch (error) {
      console.error('No se pudo recargar el catálogo tras un cambio en vivo:', error);
      toast(error.message, { error: true });
    }
  };

  const HANDLERS = {
    'stock.changed': (data) => { store.applyStockEvent(data); scheduleMovementsReload(); },
    'price.changed': (data) => store.applyPriceEvent(data),
    'catalog.changed': reloadCatalog,
    'usedVehicle.changed': () => vehicles.reload(),
    'order.changed': () => orders.reload(),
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
    orders.reload();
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
