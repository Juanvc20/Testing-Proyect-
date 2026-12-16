import { api } from '../api.js';
import { html, raw, formatMoney, formatMoneyOrDash, formatDate } from '../format.js';
import { pill, kpis, toast, loading, errorNotice, isUnauthorized, authRequiredView } from '../components/ui.js';

/** Requisa diaria: faltantes del almacén + piezas que pidieron los clientes. */
export async function render(el, _params, { isCurrent }) {
  el.innerHTML = html`
    <div class="section-head"><div><div class="eyebrow">Operación</div><h1>Requisa diaria</h1></div><span class="mono muted" id="code"></span></div>
    <div id="kpis">${raw(loading())}</div>
    <section>
      <div class="table-box"><table>
        <thead><tr><th>Pieza</th><th>Motivo</th><th class="num">Pedir</th><th class="num">Costo u.</th><th class="num">Precio venta u.</th>
          <th class="num">Subtotal compra</th><th>Proveedor / origen</th><th>Prioridad</th><th></th></tr></thead>
        <tbody id="lines"></tbody><tfoot id="foot"></tfoot>
      </table></div>
      <p class="muted" style="font-size:.85rem">* Precio estimado: pieza fuera de catálogo, pendiente de cotización. Al vender una pieza por debajo de su mínimo, aparece aquí automáticamente.</p>
    </section>
    <details class="panel"><summary>Registrar pieza solicitada por un cliente</summary>
      <form id="req-form" class="form-grid" novalidate>
        <div class="field" style="grid-column:span 2"><label for="rq-name">Pieza</label><input type="text" id="rq-name" name="name" required placeholder="Faro trasero izquierdo"></div>
        <div class="field" style="grid-column:span 2"><label for="rq-veh">Vehículo</label><input type="text" id="rq-veh" name="vehicle" required placeholder="Tesla Model 3 2021"></div>
        <div class="field"><label for="rq-qty">Cantidad</label><input type="number" id="rq-qty" name="quantity" min="1" value="1"></div>
        <div class="field"><label for="rq-cost">Costo estimado u.</label><input type="number" id="rq-cost" name="estimatedCost" min="0" step="0.01" value="0"></div>
        <div class="field"><label for="rq-price">Precio estimado u.</label><input type="number" id="rq-price" name="estimatedPrice" min="0" step="0.01" value="0"></div>
        <div class="field"><label for="rq-sup">Proveedor / país</label><input type="text" id="rq-sup" name="supplier" placeholder="Cotizar · EE. UU."></div>
        <div class="field"><label for="rq-prio">Prioridad</label><select id="rq-prio" name="priority"><option>Alta</option><option selected>Media</option><option>Baja</option></select></div>
        <div class="form-actions" style="grid-column:1/-1"><button class="btn btn--primary" type="submit">Añadir a la requisa</button></div>
      </form>
    </details>`;

  const $ = (s) => el.querySelector(s);

  async function load() {
    const rq = await api.requisition();
    if (!isCurrent()) return;
    $('#code').textContent = `${rq.code} · ${formatDate(rq.date)}`;
    const alta = rq.lines.filter((l) => l.priority === 'Alta').length;
    $('#kpis').innerHTML = html`${kpis([
      [rq.lines.length, 'líneas en la requisa', `${alta} de prioridad alta`],
      [rq.totals.units, 'unidades a pedir', ''],
      [formatMoneyOrDash(rq.totals.purchaseTotal), 'costo de compra', 'incluye estimados'],
      [formatMoney(rq.totals.potentialSales), 'venta potencial', Number.isFinite(rq.totals.purchaseTotal) ? `margen bruto ${formatMoney(rq.totals.potentialSales - rq.totals.purchaseTotal)}` : ''],
    ])}`;
    const star = (l) => (l.estimated ? '*' : '');
    $('#lines').innerHTML = rq.lines.length ? html`${rq.lines.map((l) => raw(html`<tr>
      <td class="wrap"><strong>${l.name}</strong><span class="sub">${l.fitment}${l.partSku ? raw(html` · <span class="mono">${l.partSku}</span>`) : ''}</span></td>
      <td class="wrap">${l.reason}<span class="sub">${l.detail}</span></td>
      <td class="num">${l.quantity}</td>
      <td class="num">${formatMoneyOrDash(l.unitCost)}${Number.isFinite(l.unitCost) ? star(l) : ''}</td>
      <td class="num price-cell">${formatMoney(l.unitPrice)}${star(l)}</td>
      <td class="num">${formatMoneyOrDash(l.quantity * l.unitCost)}</td>
      <td>${l.supplier ?? '—'}</td>
      <td>${pill(l.priority)}</td>
      <td>${l.requestId ? raw(html`<button class="btn btn--small" type="button" data-ordered="${l.requestId}">Marcar pedida</button>`) : ''}</td>
    </tr>`))}` : html`<tr><td colspan="9" class="empty">Todo el inventario está sobre el mínimo. No hay nada que pedir hoy.</td></tr>`;
    $('#foot').innerHTML = html`<tr><td colspan="5">Total requisa · venta potencial ${formatMoney(rq.totals.potentialSales)}</td>
      <td class="num">${formatMoneyOrDash(rq.totals.purchaseTotal)}</td><td colspan="3"></td></tr>`;
  }

  $('#lines').addEventListener('click', async (e) => {
    const id = e.target.closest('[data-ordered]')?.dataset.ordered; if (!id) return;
    try { await api.setRequestStatus(id, 'Pedida'); toast(`Pedido ${id} marcado como pedido al proveedor`); load(); }
    catch (err) { toast(err.message, { error: true }); }
  });
  $('#req-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    for (const k of ['quantity', 'estimatedCost', 'estimatedPrice']) data[k] = Number(data[k]);
    try { const r = await api.createRequest(data); toast(`${r.name} añadida a la requisa (${r.id})`); e.target.reset(); load(); }
    catch (err) { toast(err.message, { error: true }); }
  });

  try { await load(); } catch (err) {
    if (isUnauthorized(err)) el.innerHTML = authRequiredView('Requisa diaria');
    else $('#kpis').innerHTML = errorNotice(err);
  }
}
