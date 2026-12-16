import { html, raw, formatMoney } from '../format.js';
import { partImage } from '../images.js';

// ---- Pills: estado expresado con forma y color, no solo con texto ----
const TONE = {
  Nuevo: 'ok', Usado: 'warn', Reacondicionado: 'info',
  almacen: 'ok', transito: 'info', vendido: 'mute',
  Alta: 'bad', Media: 'warn', Baja: 'mute',
  Abierta: 'bad', 'En proceso': 'warn', Resuelta: 'ok',
  Pendiente: 'warn', Pedida: 'ok',
};
export const STATUS_LABEL = { almacen: 'En almacén', transito: 'Importado · en tránsito', vendido: 'Vendido' };

export const pill = (value, label = STATUS_LABEL[value] ?? value) =>
  raw(html`<span class="pill pill--${TONE[value] ?? 'mute'}">${label}</span>`);

// ---- Avisos ----
export function toast(message, { error = false } = {}) {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast${error ? ' toast--error' : ''}`;
  el.textContent = message;
  box.append(el);
  setTimeout(() => el.remove(), error ? 6000 : 3000);
}

// ---- KPIs ----
export const kpis = (items) => raw(html`<div class="kpis">${items.map(([value, label, note]) =>
  raw(html`<div class="kpi"><b>${value}</b><span>${label}</span>${note ? raw(html`<small>${note}</small>`) : ''}</div>`))}</div>`);

// ---- Tarjeta de producto ----
/** Miniatura: la ilustración de la categoría si existe; si no, el nombre de la categoría como antes. */
function productThumb(category) {
  const image = partImage(category);
  if (!image) return raw(html`<div class="product__thumb" aria-hidden="true">${category}</div>`);
  return raw(html`<div class="product__thumb product__thumb--image" aria-hidden="true"><img class="product__image" src="${image.src}" alt="" width="${image.width}" height="${image.height}" loading="lazy" decoding="async"></div>`);
}

export function productCard(p) {
  const stockNote = p.stock > 0
    ? raw(html`<span class="stock-note ${p.belowMinimum ? 'stock-note--low' : ''}" data-live-stock>${stockLabel(p)}</span>`)
    : p.inTransit > 0
      ? raw(html`<span class="stock-note" data-live-stock>${stockLabel(p)}</span>`)
      : raw(html`<span class="stock-note stock-note--low" data-live-stock>${stockLabel(p)}</span>`);
  return raw(html`
    <article class="product" data-sku="${p.sku}">
      ${productThumb(p.category)}
      <div class="product__body">
        <span class="product__name">${p.name}</span>
        <span class="product__fit">${p.brand} · ${p.fitment}</span>
        <span class="mono muted">OEM ${p.oem}</span>
        <div class="product__meta">${pill(p.condition)}<span class="pill pill--mute">${p.origin}</span></div>
      </div>
      <div class="product__foot">
        <div><div class="price" data-live-price>${formatMoney(p.price)}</div>${stockNote}</div>
        <button class="btn btn--primary btn--small" type="button" data-add="${p.sku}" ${p.stock > 0 ? '' : 'disabled'}>
          ${addButtonLabel(p.stock)}
        </button>
      </div>
    </article>`);
}

// ---- Actualización en vivo de las tarjetas (sin recargar ni cambiar el diseño) ----
const stockLabel = ({ stock, inTransit }) => {
  if (stock > 0) return `${stock} en almacén`;
  return inTransit > 0 ? `Importando · llegan ${inTransit}` : 'Agotado';
};
const addButtonLabel = (stock) => (stock > 0 ? 'Añadir' : 'Sin stock');
const isLowStockNote = ({ stock, inTransit, belowMinimum }) => (stock > 0 ? belowMinimum : inTransit === 0);
const cardsOf = (sku) => [...document.querySelectorAll('article.product[data-sku]')].filter((card) => card.dataset.sku === sku);

/** Aplica un evento `stock.changed` a las tarjetas visibles de esa pieza. */
export function applyLiveStock(event) {
  for (const card of cardsOf(event.sku)) {
    const note = card.querySelector('[data-live-stock]');
    note?.classList.toggle('stock-note--low', isLowStockNote(event));
    if (note) note.textContent = stockLabel(event);
    const button = card.querySelector('[data-add]');
    if (!button) continue;
    button.disabled = event.stock <= 0;
    button.textContent = addButtonLabel(event.stock);
  }
}

/** Aplica un evento `price.changed` a las tarjetas visibles de esa pieza. */
export function applyLivePrice(event) {
  for (const card of cardsOf(event.sku)) {
    const price = card.querySelector('[data-live-price]');
    if (price) price.textContent = formatMoney(event.price);
  }
}

/** Estado de carga y error comunes a todas las vistas. */
export const loading = (what = 'Cargando…') => html`<p class="loading">${what}</p>`;
const HTTP_UNAUTHORIZED = 401;
export const isUnauthorized = (err) => err?.status === HTTP_UNAUTHORIZED;

/** Aviso para las secciones de operación cuando no hay sesión de administrador (clases ya existentes). */
export const authRequiredNotice = () => html`<p class="notice">Inicia sesión como administrador para ver esta sección. <a href="/login.html">Ir a iniciar sesión</a></p>`;

/** Sustituye toda una vista de operación por su título y el aviso de sesión (mismo marcado que sus cabeceras). */
export const authRequiredView = (title) => html`
  <div class="section-head"><div><div class="eyebrow">Operación</div><h1>${title}</h1></div></div>
  ${raw(authRequiredNotice())}`;

export const errorNotice = (err) => (isUnauthorized(err)
  ? authRequiredNotice()
  : html`<p class="notice">No se pudo cargar: ${err.message}. Revisa que el servidor esté encendido y vuelve a intentarlo.</p>`);
