import { api } from '../api.js';
import { html, raw } from '../format.js';
import { productCard, loading, errorNotice } from '../components/ui.js';
import { mountVehiclePicker } from '../components/vehiclePicker.js';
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
