import { api } from '../api.js';
import { html, raw } from '../format.js';
import { productCard, loading, errorNotice } from '../components/ui.js';
import { mountVehiclePicker } from '../components/vehiclePicker.js';
import { formatMoney, formatMileage } from '../format.js';
import { getVehicle, setVehicle } from '../vehicle.js';

/** Inicio de la tienda: buscador por vehículo, categorías y destacados. */
export async function render(el, _params, { navigate, isCurrent }) {
  el.innerHTML = html`
    <section class="hero">
      <div>
        <div class="eyebrow" style="color:inherit;opacity:.7">Nuevas · usadas · reacondicionadas · importadas</div>
        <h1>La pieza exacta para tu vehículo</h1>
      </div>
      <p>Elige marca, modelo y año y te mostramos solo las piezas compatibles, con su número OEM, condición y país de origen.</p>
      <div id="picker">${raw(loading('Cargando marcas…'))}</div>
    </section>
    <section class="used-banner" aria-labelledby="used-banner-title">
      <div class="used-banner__text">
        <div class="eyebrow">Segunda mano</div>
        <h2 id="used-banner-title">Vehículos usados</h2>
        <p class="used-banner__lead">Vehículos de segunda mano con marca, modelo, año y millaje a la vista, para que compares antes de venir.</p>
        <a class="btn btn--primary" href="#usados">Ver vehículos usados</a>
      </div>
      <ul class="used-banner__list" aria-label="Algunos vehículos usados" data-used-highlights></ul>
    </section>
    <section>
      <div class="section-head"><h2>Categorías</h2><a href="#catalogo">Ver todo el catálogo</a></div>
      <div class="grid-cards" id="cats">${raw(loading())}</div>
    </section>
    <section>
      <div class="section-head"><h2>Destacados</h2></div>
      <div class="grid-cards" id="featured">${raw(loading())}</div>
    </section>
    <section>
      <div class="section-head"><h2>Importaciones en camino</h2><a href="#catalogo?status=transito">Ver todas</a></div>
      <div class="grid-cards" id="transit">${raw(loading())}</div>
    </section>`;

  paintUsedHighlights(el, isCurrent);

  try {
    const [vehicles, categories, featured, transit] = await Promise.all([
      api.vehicles(), api.categories(), api.parts({ featured: true }), api.parts({ status: 'transito' }),
    ]);
    if (!isCurrent()) return;

    mountVehiclePicker(el.querySelector('#picker'), vehicles, {
      initial: getVehicle(),
      onSubmit: (v) => { setVehicle(v); navigate('catalogo', v); },
    });

    el.querySelector('#cats').innerHTML = html`${categories.map((c) => raw(html`
      <a class="cat-card" href="#catalogo?category=${encodeURIComponent(c.name)}">
        <strong>${c.name}</strong><span>${c.count} referencias · ${c.inStock} con stock</span>
      </a>`))}`;
    el.querySelector('#featured').innerHTML = html`${featured.items.slice(0, 8).map(productCard)}`;
    el.querySelector('#transit').innerHTML = transit.items.length
      ? html`${transit.items.slice(0, 4).map(productCard)}`
      : html`<p class="muted">No hay importaciones en tránsito.</p>`;
  } catch (err) {
    el.querySelector('#picker').innerHTML = errorNotice(err);
  }
}

const HIGHLIGHT_COUNT = 3;

/** Rellena el bloque de vehículos usados. Si falla, el bloque queda con su texto y el enlace; el error se registra. */
async function paintUsedHighlights(el, isCurrent) {
  try {
    const { items } = await api.usedVehicles();
    if (!isCurrent()) return;
    el.querySelector('[data-used-highlights]').innerHTML = html`${items.slice(0, HIGHLIGHT_COUNT).map((vehicle) => raw(html`
      <li class="used-banner__item">
        <span><span class="used-banner__name">${vehicle.brand} ${vehicle.model} ${vehicle.year}</span>
          <span class="used-banner__meta"> · ${formatMileage(vehicle.mileage)}</span></span>
        <span class="price">${formatMoney(vehicle.price)}</span>
      </li>`))}`;
  } catch (error) {
    console.error('No se pudieron cargar los vehículos usados destacados:', error);
  }
}
