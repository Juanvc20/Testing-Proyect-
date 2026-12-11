import { api } from '../api.js';
import { html, raw, formatMoney } from '../format.js';
import { getCart, setQuantity, removeFromCart, clearCart, onCartChange } from '../cart.js';
import { toast } from '../components/ui.js';

/** Carrito: ajustar cantidades y confirmar la compra contra el backend (descuenta stock). */
export function render(el) {
  const paint = () => {
    const cart = getCart();
    if (!cart.items.length) {
      el.innerHTML = html`<h1>Carrito</h1>
        <div class="panel"><p>Tu carrito está vacío.</p><p><a class="btn btn--primary" href="#catalogo">Ir al catálogo</a></p></div>`;
      return;
    }
    el.innerHTML = html`
      <h1>Carrito</h1>
      <div class="two-col">
        <section class="panel" aria-label="Piezas en el carrito">
          ${cart.items.map((l) => raw(html`
            <div class="cart-line">
              <div><strong>${l.name}</strong><span class="muted" style="display:block;font-size:.85rem">${l.fitment} · <span class="mono">${l.sku}</span></span></div>
              <input class="qty" type="number" min="1" max="${l.maxStock}" value="${l.quantity}" data-qty="${l.sku}" aria-label="Cantidad de ${l.name}">
              <span class="num">${formatMoney(l.price * l.quantity)}</span>
              <button class="btn btn--small btn--danger" type="button" data-remove="${l.sku}">Quitar</button>
            </div>`))}
        </section>
        <form class="panel" id="checkout" novalidate>
          <h2>Resumen</h2>
          <div class="cart-total"><span>${cart.units} unidad${cart.units === 1 ? '' : 'es'}</span><span class="price">${formatMoney(cart.subtotal)}</span></div>
          <div class="field"><label for="customer">Nombre del cliente o taller</label>
            <input type="text" id="customer" autocomplete="name" placeholder="Cliente de mostrador"></div>
          <p class="muted" style="font-size:.85rem">El envío y los impuestos se calculan al despachar.</p>
          <div class="form-actions"><button class="btn" type="button" id="empty">Vaciar</button>
            <button class="btn btn--primary" type="submit">Confirmar compra</button></div>
        </form>
      </div>`;
  };

  // Repinta con cualquier cambio del carrito (también los que terminan después de abrir esta vista).
  let confirmed = false;
  const off = onCartChange(() => {
    if (!el.isConnected) { off(); return; }
    if (!confirmed) paint();
  });

  el.addEventListener('change', (e) => {
    const sku = e.target.dataset?.qty;
    if (sku) setQuantity(sku, Number(e.target.value));
  });
  el.addEventListener('click', (e) => {
    const sku = e.target.dataset?.remove;
    if (sku) removeFromCart(sku);
    if (e.target.id === 'empty') clearCart();
  });
  el.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const { items } = getCart();
      const order = await api.placeOrder({
        customer: el.querySelector('#customer').value,
        lines: items.map((l) => ({ sku: l.sku, quantity: l.quantity })),
      });
      confirmed = true;
      clearCart();
      el.innerHTML = html`<h1>Compra confirmada</h1>
        <div class="panel"><p>Pedido <strong class="mono">${order.id}</strong> por <strong>${formatMoney(order.total)}</strong>.</p>
        <p class="muted">El stock ya se descontó del inventario.</p>
        <p><a class="btn btn--primary" href="#catalogo">Seguir comprando</a> <a class="btn" href="#inventario">Ver inventario</a></p></div>`;
    } catch (err) {
      toast(err.message, { error: true });
      btn.disabled = false;
    }
  });

  paint();
}
