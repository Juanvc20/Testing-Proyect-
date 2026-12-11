import { api } from '../api.js';
import { html, raw } from '../format.js';
import { productCard, loading, errorNotice } from '../components/ui.js';
import { clearVehicle, vehicleLabel } from '../vehicle.js';

const SORTS = [
  ['name', 'asc', 'Nombre (A–Z)'],
  ['price', 'asc', 'Precio: menor a mayor'],
  ['price', 'desc', 'Precio: mayor a menor'],
  ['stock', 'desc', 'Más stock'],
];

/** Catálogo: categorías a la izquierda, filtros arriba, tarjetas con precio. Los filtros viven en la URL. */
export async function render(el, params, { navigate, isCurrent }) {
  const go = (changes) => navigate('catalogo', { ...params, ...changes });
  const vehicle = params.brand ? { brand: params.brand, model: params.model, year: params.year } : null;

  el.innerHTML = html`
    <div class="section-head">
      <div><div class="eyebrow">Catálogo</div><h1>${params.category || 'Todas las piezas'}</h1></div>
      ${vehicle ? raw(html`<span class="vehicle-chip">Compatibles con ${vehicleLabel(vehicle)}
        <button type="button" id="clear-vehicle" aria-label="Quitar filtro de vehículo">×</button></span>`) : ''}
    </div>
    <div class="catalog-layout">
      <aside class="sidebar" aria-label="Filtros">
        <div><div class="eyebrow">Categorías</div><div class="cat-list" id="cats">${raw(loading())}</div></div>
        <div class="field"><label for="f-cond">Condición</label>
          <select id="f-cond"><option value="">Todas</option><option>Nuevo</option><option>Usado</option><option>Reacondicionado</option></select></div>
        <div class="field"><label for="f-origin">País de origen</label><select id="f-origin"><option value="">Todos</option></select></div>
        <div class="field"><span class="label">Precio (USD)</span>
          <div class="toolbar"><input type="number" id="f-min" min="0" placeholder="Mín." aria-label="Precio mínimo" style="width:50%">
          <input type="number" id="f-max" min="0" placeholder="Máx." aria-label="Precio máximo" style="width:50%"></div></div>
        <div class="field"><label for="f-status">Disponibilidad</label>
          <select id="f-status"><option value="">Todo</option><option value="almacen">En almacén</option><option value="transito">Importado · en tránsito</option></select></div>
      </aside>
      <section>
        <div class="toolbar">
          <input type="search" id="f-q" placeholder="Buscar por pieza, nº OEM, SKU o modelo" aria-label="Buscar">
          <select id="f-sort" aria-label="Ordenar">${SORTS.map(([k, d, l]) => raw(html`<option value="${k}:${d}">${l}</option>`))}</select>
        </div>
        <p class="muted" id="count"></p>
        <div class="grid-cards" id="results">${raw(loading('Buscando piezas…'))}</div>
      </section>
    </div>`;

  const $ = (s) => el.querySelector(s);
  $('#f-cond').value = params.condition ?? '';
  $('#f-status').value = params.status ?? '';
  $('#f-q').value = params.q ?? '';
  $('#f-min').value = params.minPrice ?? '';
  $('#f-max').value = params.maxPrice ?? '';
  $('#f-sort').value = `${params.sort ?? 'name'}:${params.dir ?? 'asc'}`;

  $('#clear-vehicle')?.addEventListener('click', () => { clearVehicle(); go({ brand: '', model: '', year: '' }); });
  $('#f-cond').addEventListener('change', (e) => go({ condition: e.target.value }));
  $('#f-origin').addEventListener('change', (e) => go({ origin: e.target.value }));
  $('#f-status').addEventListener('change', (e) => go({ status: e.target.value }));
  $('#f-min').addEventListener('change', (e) => go({ minPrice: e.target.value }));
  $('#f-max').addEventListener('change', (e) => go({ maxPrice: e.target.value }));
  $('#f-sort').addEventListener('change', (e) => { const [sort, dir] = e.target.value.split(':'); go({ sort, dir }); });
  let t;
  $('#f-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => go({ q: e.target.value }), 350); });

  try {
    const [categories, origins, result] = await Promise.all([
      api.categories(), api.origins(), api.parts({ ...params, sort: params.sort ?? 'name' }),
    ]);
    if (!isCurrent()) return;

    $('#cats').innerHTML = html`
      <button type="button" data-cat="" aria-pressed="${!params.category}">Todas</button>
      ${categories.map((c) => raw(html`<button type="button" data-cat="${c.name}" aria-pressed="${params.category === c.name}">
        <span>${c.name}</span><span class="count">${c.count}</span></button>`))}`;
    $('#cats').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cat]');
      if (b) go({ category: b.dataset.cat });
    });

    $('#f-origin').innerHTML = html`<option value="">Todos</option>${origins.map((o) => raw(html`<option>${o}</option>`))}`;
    $('#f-origin').value = params.origin ?? '';

    $('#count').textContent = `${result.total} pieza${result.total === 1 ? '' : 's'}`;
    $('#results').innerHTML = result.items.length
      ? html`${result.items.map(productCard)}`
      : html`<p class="empty">Ninguna pieza coincide con estos filtros. Prueba quitando alguno o
          <a href="#requisa">pídenos la pieza</a> y la importamos.</p>`;

    if (params.q) { const q = $('#f-q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  } catch (err) {
    $('#results').innerHTML = errorNotice(err);
  }
}
