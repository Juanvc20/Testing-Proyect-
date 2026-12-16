import { api } from '../api.js';
import { html, raw, formatMoney, formatMoneyOrDash, formatDate } from '../format.js';
import { pill, kpis, toast, loading, errorNotice, isUnauthorized, authRequiredView } from '../components/ui.js';

const STATUSES = ['Abierta', 'En proceso', 'Resuelta'];

/** Atención al cliente: quejas ligadas a pedidos, con su costo de solución. */
export async function render(el, _params, { isCurrent }) {
  el.innerHTML = html`
    <div class="section-head"><div><div class="eyebrow">Operación</div><h1>Quejas y atención al cliente</h1></div></div>
    <div id="kpis">${raw(loading())}</div>
    <section>
      <div class="table-box"><table>
        <thead><tr><th>Ticket</th><th>Pedido</th><th class="num">Monto pedido</th><th>Detalle</th><th>Acción</th>
          <th class="num">Costo de la solución</th><th>Estado</th></tr></thead>
        <tbody id="rows"></tbody><tfoot id="foot"></tfoot>
      </table></div>
    </section>
    <details class="panel"><summary>Registrar nueva queja</summary>
      <form id="qj-form" class="form-grid" novalidate>
        <div class="field"><label for="qj-order">Pedido</label><select id="qj-order" name="orderId" required></select></div>
        <div class="field" style="grid-column:span 2"><label for="qj-detail">¿Qué pasó?</label><textarea id="qj-detail" name="detail" required></textarea></div>
        <div class="field" style="grid-column:span 2"><label for="qj-action">Acción propuesta</label><textarea id="qj-action" name="action"></textarea></div>
        <div class="field"><label for="qj-cost">Costo de la solución (USD)</label><input type="number" id="qj-cost" name="resolutionCost" min="0" step="0.01" value="0"></div>
        <div class="form-actions" style="grid-column:1/-1"><button class="btn btn--primary" type="submit">Abrir ticket</button></div>
      </form>
    </details>`;

  const $ = (s) => el.querySelector(s);

  async function load() {
    const [{ items, open, resolutionCostTotal }, orders] = await Promise.all([api.complaints(), api.orders()]);
    if (!isCurrent()) return;
    const exposure = items.filter((c) => c.status !== 'Resuelta').reduce((s, c) => s + c.resolutionCost, 0); // NaN si el servidor redactó el costo (vendedor)
    $('#kpis').innerHTML = html`${kpis([
      [open, 'quejas abiertas', `de ${items.length} registradas`],
      [formatMoneyOrDash(exposure), 'costo pendiente', 'quejas sin resolver'],
      [formatMoneyOrDash(resolutionCostTotal), 'costo total de soluciones', ''],
    ])}`;
    $('#rows').innerHTML = items.length ? html`${items.map((c) => raw(html`<tr>
      <td class="mono">${c.id}<span class="sub">${formatDate(c.createdAt)}</span></td>
      <td class="mono">${c.orderId}</td>
      <td class="num">${formatMoney(c.orderAmount)}</td>
      <td class="wrap">${c.detail}</td>
      <td class="wrap">${c.action || '—'}</td>
      <td class="num">${formatMoneyOrDash(c.resolutionCost)}</td>
      <td><div style="display:grid;gap:6px">${pill(c.status)}
        <select data-status="${c.id}" aria-label="Cambiar estado de ${c.id}">
          ${STATUSES.map((s) => raw(html`<option ${s === c.status ? 'selected' : ''}>${s}</option>`))}
        </select></div></td>
    </tr>`))}` : html`<tr><td colspan="7" class="empty">No hay quejas registradas.</td></tr>`;
    $('#foot').innerHTML = html`<tr><td colspan="5">Costo total de las soluciones</td><td class="num">${formatMoneyOrDash(resolutionCostTotal)}</td><td></td></tr>`;
    $('#qj-order').innerHTML = html`${orders.map((o) => raw(html`<option value="${o.id}">${o.id} · ${o.customer} · ${formatMoney(o.total)}</option>`))}`;
  }

  $('#rows').addEventListener('change', async (e) => {
    const id = e.target.dataset.status; if (!id) return;
    try { await api.setComplaintStatus(id, e.target.value); toast(`${id}: ${e.target.value}`); }
    catch (err) { toast(err.message, { error: true }); }
    load();
  });
  $('#qj-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    data.resolutionCost = Number(data.resolutionCost);
    try { const c = await api.createComplaint(data); toast(`Ticket ${c.id} abierto`); e.target.reset(); load(); }
    catch (err) { toast(err.message, { error: true }); }
  });

  try { await load(); } catch (err) {
    if (isUnauthorized(err)) el.innerHTML = authRequiredView('Quejas y atención al cliente');
    else $('#kpis').innerHTML = errorNotice(err);
  }
}
