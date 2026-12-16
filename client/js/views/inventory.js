import { api } from '../api.js';
import { html, raw, formatMoney, formatMoneyOrDash } from '../format.js';
import { pill, kpis, toast, loading, errorNotice, isUnauthorized, authRequiredView, STATUS_LABEL } from '../components/ui.js';

const TABS = [['', 'Todo'], ['almacen', 'En almacén'], ['transito', 'Importado'], ['vendido', 'Vendido']];
const COLUMNS = [
  ['sku', 'SKU / OEM'], ['name', 'Pieza'], ['brand', 'Vehículo'], ['condition', 'Condición'], ['origin', 'Origen'],
  [null, 'Estado'], ['stock', 'Almacén', true], [null, 'En camino', true], [null, 'Vendidas', true], [null, 'Ubicación'],
  ['cost', 'Costo u.', true], ['price', 'Precio venta u.', true], ['stockValue', 'Valor en almacén', true], [null, ''],
];
const CATEGORIES = ['Frenos', 'Motor', 'Transmisión', 'Suspensión', 'Eléctrico', 'Carrocería', 'Refrigeración', 'Interior', 'Escape', 'Llantas'];
const CONDITIONS = ['Nuevo', 'Usado', 'Reacondicionado'];

/** Inventario: resumen, tabla filtrable/ordenable y alta/edición de piezas. */
export async function render(el, _params, { isCurrent }) {
  const state = { status: '', q: '', sort: 'sku', dir: 'asc', editing: null };

  el.innerHTML = html`
    <div class="section-head"><div><div class="eyebrow">Operación</div><h1>Inventario</h1></div></div>
    <div id="kpis">${raw(loading())}</div>
    <details class="panel" id="form-panel"><summary id="form-title">Añadir pieza</summary><form id="part-form" novalidate></form></details>
    <section>
      <div class="section-head">
        <div class="tabs" role="group" aria-label="Filtrar por estado" id="tabs"></div>
        <input type="search" id="q" placeholder="Buscar pieza, SKU, OEM, modelo…" aria-label="Buscar" style="max-width:360px">
      </div>
      <div class="table-box"><table><thead><tr id="thead"></tr></thead><tbody id="tbody"></tbody></table></div>
      <div class="table-foot"><span id="count"></span><span>Precios en USD · clic en un encabezado para ordenar</span></div>
    </section>`;

  const $ = (s) => el.querySelector(s);

  async function loadSummary() {
    const s = await api.inventorySummary();
    if (!isCurrent()) return;
    $('#kpis').innerHTML = html`${kpis([
      [s.unitsInWarehouse, 'unidades en almacén', `${formatMoneyOrDash(s.valueAtCost)} a costo · ${formatMoney(s.valueAtPrice)} a venta`],
      [s.unitsInTransit, 'unidades importadas en camino', `${formatMoneyOrDash(s.transitValueAtCost)} a costo`],
      [s.unitsSold, 'unidades vendidas', `${formatMoney(s.salesRevenue)} en ventas`],
      [s.belowMinimum, 'referencias bajo mínimo', 'pasan a la requisa'],
    ])}`;
  }

  async function loadTable() {
    $('#tabs').innerHTML = html`${TABS.map(([k, l]) => raw(html`<button type="button" data-tab="${k}" aria-pressed="${state.status === k}">${l}</button>`))}`;
    $('#thead').innerHTML = html`${COLUMNS.map(([k, l, num]) => raw(html`<th class="${num ? 'num' : ''}" ${k ? raw(`data-sort="${k}"`) : ''}
      aria-sort="${state.sort === k ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none'}">${l}${state.sort === k ? (state.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th>`))}`;
    const { items, total } = await api.parts({ status: state.status, q: state.q, sort: state.sort, dir: state.dir });
    if (!isCurrent()) return;
    const value = items.reduce((s, p) => s + p.stockValue, 0);
    $('#count').textContent = `${total} referencias · valor en almacén a precio de venta: ${formatMoney(value)}`;
    $('#tbody').innerHTML = items.length ? html`${items.map(row)}` : html`<tr><td colspan="${COLUMNS.length}" class="empty">Ninguna pieza coincide.</td></tr>`;
  }

  const row = (p) => raw(html`<tr>
    <td><span class="mono">${p.sku}</span><span class="sub mono">OEM ${p.oem}</span></td>
    <td>${p.name}<span class="sub">${p.category}</span></td>
    <td>${p.brand}<span class="sub">${p.fitment}</span></td>
    <td>${pill(p.condition)}</td>
    <td>${p.origin}</td>
    <td>${p.statuses.length ? p.statuses.map((s) => pill(s, STATUS_LABEL[s])) : pill('vendido', 'Agotado')}</td>
    <td class="num ${p.belowMinimum ? 'low' : ''}">${p.stock}<span class="sub">mín. ${p.minStock}</span></td>
    <td class="num">${p.inTransit}</td>
    <td class="num">${p.sold}</td>
    <td class="mono">${p.location}</td>
    <td class="num">${formatMoneyOrDash(p.cost)}</td>
    <td class="num price-cell">${formatMoney(p.price)}<span class="sub">margen ${p.margin ?? '—'} %</span></td>
    <td class="num">${formatMoney(p.stockValue)}</td>
    <td><button class="btn btn--small" type="button" data-edit="${p.sku}">Editar</button></td>
  </tr>`);

  function paintForm(part = null) {
    state.editing = part?.sku ?? null;
    $('#form-title').textContent = part ? `Editar ${part.sku}` : 'Añadir pieza';
    const v = (k, d = '') => part?.[k] ?? d;
    const opt = (list, cur) => list.map((x) => raw(html`<option ${x === cur ? 'selected' : ''}>${x}</option>`));
    $('#part-form').innerHTML = html`
      <div class="form-grid">
        <div class="field"><label for="pf-sku">SKU</label><input type="text" id="pf-sku" name="sku" value="${v('sku')}" ${part ? 'readonly' : ''} required></div>
        <div class="field"><label for="pf-oem">Nº OEM</label><input type="text" id="pf-oem" name="oem" value="${v('oem')}" required></div>
        <div class="field" style="grid-column:span 2"><label for="pf-name">Pieza</label><input type="text" id="pf-name" name="name" value="${v('name')}" required></div>
        <div class="field"><label for="pf-cat">Categoría</label><select id="pf-cat" name="category">${opt(CATEGORIES, v('category'))}</select></div>
        <div class="field"><label for="pf-brand">Marca del vehículo</label><input type="text" id="pf-brand" name="brand" value="${v('brand')}" placeholder="Toyota, BMW… o Universal" required></div>
        <div class="field"><label for="pf-models">Modelos (separados por coma)</label><input type="text" id="pf-models" name="models" value="${(part?.models ?? []).join(', ')}"></div>
        <div class="field"><label for="pf-yf">Año desde</label><input type="number" id="pf-yf" name="yearFrom" value="${v('yearFrom')}"></div>
        <div class="field"><label for="pf-yt">Año hasta</label><input type="number" id="pf-yt" name="yearTo" value="${v('yearTo')}"></div>
        <div class="field"><label for="pf-fit">Compatibilidad (texto)</label><input type="text" id="pf-fit" name="fitment" value="${v('fitment')}"></div>
        <div class="field"><label for="pf-cond">Condición</label><select id="pf-cond" name="condition">${opt(CONDITIONS, v('condition'))}</select></div>
        <div class="field"><label for="pf-origin">País de origen</label><input type="text" id="pf-origin" name="origin" value="${v('origin')}" required></div>
        <div class="field"><label for="pf-sup">Proveedor</label><input type="text" id="pf-sup" name="supplier" value="${v('supplier')}" required></div>
        <div class="field"><label for="pf-loc">Ubicación</label><input type="text" id="pf-loc" name="location" value="${v('location')}" placeholder="A-03-2"></div>
        <div class="field"><label for="pf-stock">En almacén</label><input type="number" id="pf-stock" name="stock" min="0" value="${v('stock', 0)}"></div>
        <div class="field"><label for="pf-transit">En camino</label><input type="number" id="pf-transit" name="inTransit" min="0" value="${v('inTransit', 0)}"></div>
        <div class="field"><label for="pf-min">Stock mínimo</label><input type="number" id="pf-min" name="minStock" min="0" value="${v('minStock', 1)}"></div>
        <div class="field"><label for="pf-cost">Costo u. (USD)</label><input type="number" id="pf-cost" name="cost" min="0" step="0.01" value="${v('cost')}" required></div>
        <div class="field"><label for="pf-price">Precio venta u. (USD)</label><input type="number" id="pf-price" name="price" min="0" step="0.01" value="${v('price')}" required></div>
      </div>
      <div class="form-actions">
        ${part ? raw('<button class="btn btn--danger" type="button" id="pf-delete">Eliminar pieza</button>') : ''}
        <button class="btn" type="button" id="pf-cancel">Cancelar</button>
        <button class="btn btn--primary" type="submit">${part ? 'Guardar cambios' : 'Añadir pieza'}</button>
      </div>`;
  }

  function readForm() {
    const data = Object.fromEntries(new FormData($('#part-form')));
    data.models = data.models.split(',').map((s) => s.trim()).filter(Boolean);
    for (const k of ['stock', 'inTransit', 'minStock', 'cost', 'price']) data[k] = Number(data[k] || 0);
    for (const k of ['yearFrom', 'yearTo']) data[k] = data[k] ? Number(data[k]) : null;
    return data;
  }

  // ---- Eventos ----
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { state.status = b.dataset.tab; loadTable(); } });
  $('#thead').addEventListener('click', (e) => {
    const th = e.target.closest('[data-sort]'); if (!th) return;
    state.dir = state.sort === th.dataset.sort && state.dir === 'asc' ? 'desc' : 'asc';
    state.sort = th.dataset.sort; loadTable();
  });
  let t;
  $('#q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value; loadTable(); }, 250); });
  $('#tbody').addEventListener('click', async (e) => {
    const sku = e.target.closest('[data-edit]')?.dataset.edit; if (!sku) return;
    paintForm(await api.part(sku));
    $('#form-panel').open = true;
    $('#form-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#part-form').addEventListener('click', async (e) => {
    if (e.target.id === 'pf-cancel') { paintForm(); $('#form-panel').open = false; }
    if (e.target.id === 'pf-delete') {
      if (e.target.dataset.confirm !== 'yes') { e.target.dataset.confirm = 'yes'; e.target.textContent = 'Confirmar: eliminar definitivamente'; return; }
      try { await api.deletePart(state.editing); toast(`Pieza ${state.editing} eliminada`); paintForm(); $('#form-panel').open = false; refresh(); }
      catch (err) { toast(err.message, { error: true }); }
    }
  });
  $('#part-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = readForm();
      const saved = state.editing ? await api.updatePart(state.editing, data) : await api.createPart(data);
      toast(state.editing ? `Pieza ${saved.sku} actualizada` : `Pieza ${saved.sku} añadida`);
      paintForm(); $('#form-panel').open = false; refresh();
    } catch (err) { toast(err.message, { error: true }); }
  });

  // Primero el resumen: si no hay sesión falla antes de pintar la tabla.
  const refresh = async () => { await loadSummary(); await loadTable(); };
  paintForm();
  try { await refresh(); } catch (err) {
    if (isUnauthorized(err)) el.innerHTML = authRequiredView('Inventario');
    else $('#kpis').innerHTML = errorNotice(err);
  }
}
