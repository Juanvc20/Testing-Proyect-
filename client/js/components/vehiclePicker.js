import { html, raw } from '../format.js';

/**
 * Selector marca → modelo → año, alimentado por GET /api/vehicles.
 * Llama a onSubmit({ brand, model, year }) al buscar.
 */
export function mountVehiclePicker(container, vehicles, { initial = null, onSubmit }) {
  container.innerHTML = html`
    <form class="vehicle-picker" novalidate>
      <div class="field"><label for="vp-brand">Marca</label>
        <select id="vp-brand" required>
          <option value="">Elige marca</option>
          ${vehicles.map((v) => raw(html`<option>${v.brand}</option>`))}
        </select></div>
      <div class="field"><label for="vp-model">Modelo</label><select id="vp-model" disabled><option value="">Elige modelo</option></select></div>
      <div class="field"><label for="vp-year">Año</label><select id="vp-year" disabled><option value="">Cualquier año</option></select></div>
      <button class="btn btn--primary" type="submit">Buscar piezas</button>
    </form>`;

  const form = container.querySelector('form');
  const brandSel = form.querySelector('#vp-brand');
  const modelSel = form.querySelector('#vp-model');
  const yearSel = form.querySelector('#vp-year');

  const modelsOf = (brand) => vehicles.find((v) => v.brand === brand)?.models ?? [];

  function fillModels() {
    const models = modelsOf(brandSel.value);
    modelSel.innerHTML = html`<option value="">Todos los modelos</option>${models.map((m) => raw(html`<option>${m.name}</option>`))}`;
    modelSel.disabled = !brandSel.value;
    fillYears();
  }
  function fillYears() {
    const years = modelsOf(brandSel.value).find((m) => m.name === modelSel.value)?.years ?? [];
    yearSel.innerHTML = html`<option value="">Cualquier año</option>${years.map((y) => raw(html`<option>${y}</option>`))}`;
    yearSel.disabled = !years.length;
  }

  brandSel.addEventListener('change', fillModels);
  modelSel.addEventListener('change', fillYears);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!brandSel.value) { brandSel.focus(); return; }
    onSubmit({ brand: brandSel.value, model: modelSel.value || null, year: yearSel.value ? Number(yearSel.value) : null });
  });

  if (initial?.brand) {
    brandSel.value = initial.brand; fillModels();
    if (initial.model) { modelSel.value = initial.model; fillYears(); }
    if (initial.year) yearSel.value = String(initial.year);
  }
}
