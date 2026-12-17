import { api } from '../api.js';
import { html, raw, formatMoney, formatMileage } from '../format.js';
import { loading, errorNotice } from '../components/ui.js';
import { vehicleImage } from '../images.js';
import { unavailableReason } from '../components/vehicleAvailability.js';

const ROUTE = 'usados';
const STATUS_PILL = Object.freeze({
  disponible: { tone: 'ok', label: 'Disponible' },
  reservado: { tone: 'warn', label: 'Reservado' },
});
const FILTER_KEYS = Object.freeze(['brand', 'minYear', 'maxYear', 'minPrice', 'maxPrice']);
const EMPTY_FILTERS = Object.freeze(Object.fromEntries(FILTER_KEYS.map((key) => [key, ''])));

/** Etiqueta de estado con forma y color (el texto siempre se muestra). */
export function statusPill(status) {
  const { tone, label } = STATUS_PILL[status] ?? { tone: 'mute', label: status };
  return raw(html`<span class="pill pill--${tone}">${label}</span>`);
}

/** «Quiero comprarlo» y «Ver estado». Con el vehículo reservado o vendido, comprar queda deshabilitado y la razón se escribe. */
function vehicleActions(vehicle) {
  const reason = unavailableReason(vehicle.status);
  const reasonId = `vehicle-reason-${vehicle.sku}`;
  return html`
    <div class="vehicle-card__actions">
      <button class="btn btn--primary btn--small" type="button" data-vehicle-action="buy" data-vehicle-sku="${vehicle.sku}"
        ${reason ? raw(html`disabled aria-describedby="${reasonId}"`) : ''}>Quiero comprarlo</button>
      <button class="btn btn--small" type="button" data-vehicle-action="status" data-vehicle-sku="${vehicle.sku}"
        aria-label="Ver estado de ${vehicle.brand} ${vehicle.model} ${vehicle.year}">Ver estado</button>
    </div>
    ${reason ? raw(html`<p class="vehicle-card__reason" id="${reasonId}">${reason}</p>`) : ''}`;
}

/** Tarjeta de un vehículo usado: marca, modelo, año, millaje, precio, descripción y estado. */
export function vehicleCard(vehicle) {
  const reserved = vehicle.status === 'reservado';
  const image = vehicleImage(vehicle);
  return raw(html`
    <article class="vehicle-card ${reserved ? 'vehicle-card--reserved' : ''} ${image ? 'vehicle-card--with-image' : ''}" data-sku="${vehicle.sku}">
      ${image ? raw(html`<img class="vehicle-card__image" src="${image.src}" alt="${image.alt}" width="${image.width}" height="${image.height}" loading="lazy" decoding="async">`) : ''}
      <header class="vehicle-card__head">
        <h3 class="vehicle-card__title">${vehicle.brand} ${vehicle.model}</h3>
        ${statusPill(vehicle.status)}
      </header>
      <dl class="vehicle-card__specs">
        <div class="vehicle-card__spec"><dt>Año</dt><dd>${vehicle.year}</dd></div>
        <div class="vehicle-card__spec"><dt>Millaje</dt><dd>${formatMileage(vehicle.mileage)}</dd></div>
      </dl>
      <p class="vehicle-card__description">${vehicle.description}</p>
      <footer class="vehicle-card__foot">
        <span class="price">${formatMoney(vehicle.price)}</span>
        <span class="mono muted">${vehicle.sku}</span>
        ${raw(vehicleActions(vehicle))}
      </footer>
    </article>`);
}

/** Vehículos usados de segunda mano, con filtros por marca, año y precio (viven en la URL). */
export async function render(el, params, { navigate, isCurrent }) {
  const filters = { ...EMPTY_FILTERS, ...Object.fromEntries(FILTER_KEYS.map((key) => [key, params[key] ?? ''])) };
  const go = (changes) => navigate(ROUTE, { ...filters, ...changes });

  el.innerHTML = html`
    <header class="section-head">
      <div><div class="eyebrow">Segunda mano</div><h1>Vehículos usados</h1></div>
      <a href="#catalogo">Ver piezas</a>
    </header>
    <form class="panel vehicle-filters" aria-label="Filtros de vehículos usados" data-used-filters>
      <div class="form-grid">
        <div class="field"><label for="used-brand">Marca</label>
          <select id="used-brand" name="brand"><option value="">Todas</option></select></div>
        <div class="field"><label for="used-min-year">Año desde</label>
          <input type="number" id="used-min-year" name="minYear" min="1950" step="1" inputmode="numeric"></div>
        <div class="field"><label for="used-max-year">Año hasta</label>
          <input type="number" id="used-max-year" name="maxYear" min="1950" step="1" inputmode="numeric"></div>
        <div class="field"><label for="used-min-price">Precio mínimo (US$)</label>
          <input type="number" id="used-min-price" name="minPrice" min="0" step="100" inputmode="numeric"></div>
        <div class="field"><label for="used-max-price">Precio máximo (US$)</label>
          <input type="number" id="used-max-price" name="maxPrice" min="0" step="100" inputmode="numeric"></div>
      </div>
      <div class="form-actions"><button class="btn" type="button" data-used-clear>Limpiar filtros</button></div>
    </form>
    <section aria-label="Resultados">
      <p class="muted" aria-live="polite" data-used-count></p>
      <div class="vehicle-grid" data-used-results>${raw(loading('Buscando vehículos…'))}</div>
    </section>`;

  const form = el.querySelector('[data-used-filters]');
  const field = (name) => form.elements.namedItem(name);
  for (const key of FILTER_KEYS) field(key).value = filters[key];

  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('change', (event) => go({ [event.target.name]: event.target.value }));
  el.querySelector('[data-used-clear]').addEventListener('click', () => go(EMPTY_FILTERS));

  try {
    const [everything, result] = await Promise.all([api.usedVehicles(), api.usedVehicles(filters)]);
    if (!isCurrent()) return;

    const brands = [...new Set(everything.items.map((vehicle) => vehicle.brand))].sort((a, b) => a.localeCompare(b, 'es'));
    field('brand').innerHTML = html`<option value="">Todas</option>${brands.map((brand) => raw(html`<option>${brand}</option>`))}`;
    field('brand').value = filters.brand;

    el.querySelector('[data-used-count]').textContent = `${result.total} vehículo${result.total === 1 ? '' : 's'}`;
    el.querySelector('[data-used-results]').innerHTML = result.items.length
      ? html`${result.items.map(vehicleCard)}`
      : html`<p class="empty">Ningún vehículo coincide con estos filtros. Prueba quitando alguno.</p>`;
  } catch (error) {
    console.error('No se pudieron cargar los vehículos usados:', error);
    el.querySelector('[data-used-results]').innerHTML = errorNotice(error);
  }
}
