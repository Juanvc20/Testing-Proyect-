import { api } from './api.js';
import { addToCart, getCart, onCartChange } from './cart.js';
import { toast, applyLiveStock, applyLivePrice } from './components/ui.js';
import { loadSession, onSessionChange } from './session.js';
import { mountVehicleActions } from './vehicleActions.js';
import { subscribeLive, onLiveStatus, LIVE_STATUS } from './live.js';
import * as store from './views/store.js';
import * as catalog from './views/catalog.js';
import * as used from './views/used.js';
import * as cart from './views/cart.js';
import * as account from './views/account.js';
import * as inventory from './views/inventory.js';
import * as requisition from './views/requisition.js';
import * as complaints from './views/complaints.js';

/** Rutas por hash: #catalogo?category=Frenos */
const ROUTES = {
  tienda: { view: store, title: 'Inicio' },
  catalogo: { view: catalog, title: 'Catálogo' },
  usados: { view: used, title: 'Vehículos usados' },
  carrito: { view: cart, title: 'Carrito' },
  cuenta: { view: account, title: 'Mi cuenta' },
  inventario: { view: inventory, title: 'Inventario' },
  requisa: { view: requisition, title: 'Requisa diaria' },
  quejas: { view: complaints, title: 'Quejas' },
};
const DEFAULT_ROUTE = 'tienda';
/** Vistas con tarjetas de producto: se repintan solas cuando cambia el catálogo. */
const LIVE_REFRESH_ROUTES = new Set(['tienda', 'catalogo', 'usados']);
const CATALOG_REFRESH_DELAY_MS = 300;
const outlet = document.getElementById('view');
let renderToken = 0;

function parseHash() {
  const [name, qs = ''] = location.hash.replace(/^#/, '').split('?');
  return { name: ROUTES[name] ? name : DEFAULT_ROUTE, params: Object.fromEntries(new URLSearchParams(qs)) };
}

/** Navega cambiando el hash; los parámetros vacíos se omiten. */
export function navigate(name, params = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString();
  const next = `#${name}${qs ? `?${qs}` : ''}`;
  if (location.hash === next) render(); else location.hash = next;
}

async function render() {
  const token = ++renderToken;
  const { name, params } = parseHash();
  const route = ROUTES[name];
  document.title = `${route.title} · AutoCore`;
  document.querySelectorAll('[data-route]').forEach((a) => {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  // Contenedor nuevo en cada navegación: los listeners de la vista anterior se van con él.
  const container = document.createElement('div');
  container.className = 'view';
  outlet.replaceChildren(container);
  await route.view.render(container, params, { navigate, isCurrent: () => token === renderToken });
  if (token === renderToken) window.scrollTo({ top: 0 });
}

// "Añadir al carrito" funciona igual en cualquier vista que muestre productos.
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-add]');
  if (!btn) return;
  btn.disabled = true;
  try {
    const part = await api.part(btn.dataset.add);
    toast(addToCart(part) ? `${part.name} añadido al carrito` : `Ya tienes el máximo disponible de ${part.name} en el carrito`);
  } catch (err) {
    toast(err.message, { error: true });
  } finally {
    btn.disabled = false;
  }
});

const countEl = document.getElementById('cart-count');
const paintCount = ({ units }) => { countEl.textContent = units; };
onCartChange(paintCount);
paintCount(getCart());

/**
 * Repinta la vista actual sin recargar la página: se construye aparte y se cambia al terminar,
 * así no hay parpadeo, no se pierde el scroll y se conserva el campo con foco.
 */
async function refreshCurrentView() {
  const { name, params } = parseHash();
  if (!LIVE_REFRESH_ROUTES.has(name)) return;
  const token = ++renderToken;
  const container = document.createElement('div');
  container.className = 'view';
  const focusedId = document.activeElement?.id;
  await ROUTES[name].view.render(container, params, { navigate, isCurrent: () => token === renderToken });
  if (token !== renderToken) return;
  outlet.replaceChildren(container);
  if (focusedId) document.getElementById(focusedId)?.focus();
}

let refreshTimer;
function scheduleViewRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshCurrentView().catch((err) => console.error('No se pudo repintar la vista en vivo:', err));
  }, CATALOG_REFRESH_DELAY_MS);
}

// Actualización en vivo: stock y precio se aplican a las tarjetas; un cambio del catálogo repinta la vista.
// Al volver la conexión tras una caída se repinta la vista: los eventos perdidos no se reenvían.
let hasBeenOnline = false;
let needsResync = false;
onLiveStatus((status) => {
  if (status === LIVE_STATUS.OFFLINE) {
    needsResync = hasBeenOnline;
    return;
  }
  hasBeenOnline = true;
  if (!needsResync) return;
  needsResync = false;
  scheduleViewRefresh();
});

subscribeLive(({ type, data }) => {
  if (type === 'stock.changed') applyLiveStock(data);
  else if (type === 'price.changed') applyLivePrice(data);
  else if (type === 'catalog.changed' || type === 'usedVehicle.changed') scheduleViewRefresh();
});

// Cabecera: «Iniciar sesión» sin sesión, «Mi cuenta» (con el nombre) para un cliente y «Panel» para administración.
const accountLink = document.querySelector('[data-account-link]');
const ACCOUNT_HEADER = Object.freeze({
  guest: { text: 'Iniciar sesión', href: '/login.html', route: null },
  customer: (profile) => ({ text: `Mi cuenta · ${profile.name}`, href: '#cuenta', route: 'cuenta' }),
  admin: () => ({ text: 'Panel', href: '/admin/', route: null }),
});
function paintAccountLink(session) {
  const view = session ? ACCOUNT_HEADER[session.kind](session.profile) : ACCOUNT_HEADER.guest;
  accountLink.textContent = view.text;
  accountLink.setAttribute('href', view.href);
  if (view.route) accountLink.dataset.route = view.route; else delete accountLink.dataset.route;
  if (!view.route) accountLink.removeAttribute('aria-current');
  else if (parseHash().name === view.route) accountLink.setAttribute('aria-current', 'page');
}
onSessionChange(paintAccountLink);
loadSession().catch((err) => console.error('No se pudo cargar la sesión:', err));

mountVehicleActions();

window.addEventListener('hashchange', render);
render();
