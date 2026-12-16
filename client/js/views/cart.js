import { api } from '../api.js';
import { html, raw, formatMoney } from '../format.js';
import { getCart, setQuantity, removeFromCart, clearCart, onCartChange, MAX_LINE_QUANTITY } from '../cart.js';
import { toast, pill } from '../components/ui.js';

const DELIVERY_SHIPPING = 'envio';
const PHONE_MIN_LENGTH = 7;
const PHONE_MAX_LENGTH = 20;
const ADDRESS_MAX_LENGTH = 200;
const NOTES_MAX_LENGTH = 300;
const CUSTOMER_MAX_LENGTH = 100;
/** Mismo conjunto de caracteres que valida el servidor (dígitos, espacios, +, - y paréntesis). */
const PHONE_PATTERN = String.raw`[0-9+\-\(\) ]{7,20}`;
const PENDING_LABEL = 'Pendiente';

/** Carrito: ajustar cantidades y confirmar el pedido contra el backend (descuenta stock y nace pendiente). */
export function render(el) {
  const readDraft = () => {
    const form = el.querySelector('#checkout');
    return form ? Object.fromEntries(new FormData(form)) : {};
  };

  const syncDelivery = () => {
    const form = el.querySelector('#checkout');
    if (!form) return;
    const shipping = form.elements.delivery.value === DELIVERY_SHIPPING;
    form.querySelector('[data-address-field]').hidden = !shipping;
    form.elements.address.required = shipping;
  };

  const paint = () => {
    const draft = readDraft(); // lo escrito sobrevive a un repintado por cambio de cantidades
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
              <input class="qty" type="number" min="1" max="${Math.min(l.maxStock, MAX_LINE_QUANTITY)}" value="${l.quantity}" data-qty="${l.sku}" aria-label="Cantidad de ${l.name}">
              <span class="num">${formatMoney(l.price * l.quantity)}</span>
              <button class="btn btn--small btn--danger" type="button" data-remove="${l.sku}">Quitar</button>
            </div>`))}
        </section>
        <form class="panel" id="checkout" aria-labelledby="checkout-title">
          <h2 id="checkout-title">Resumen</h2>
          <div class="cart-total"><span>${cart.units} unidad${cart.units === 1 ? '' : 'es'}</span><span class="price">${formatMoney(cart.subtotal)}</span></div>
          <div class="field"><label for="customer">Nombre del cliente o taller</label>
            <input type="text" id="customer" name="customer" autocomplete="name" maxlength="${CUSTOMER_MAX_LENGTH}" placeholder="Cliente de mostrador"></div>
          <div class="field"><label for="phone">Teléfono de contacto</label>
            <input class="field__tel" type="tel" id="phone" name="phone" autocomplete="tel" inputmode="tel" required
              minlength="${PHONE_MIN_LENGTH}" maxlength="${PHONE_MAX_LENGTH}" pattern="${PHONE_PATTERN}" aria-describedby="phone-help">
            <span class="field__help muted" id="phone-help">De 7 a 20 caracteres: números, espacios, +, - y paréntesis.</span></div>
          <fieldset class="choice-group">
            <legend class="choice-group__legend">Entrega</legend>
            <label class="choice-group__option"><input type="radio" name="delivery" value="recogida" required> Recogida en la tienda</label>
            <label class="choice-group__option"><input type="radio" name="delivery" value="${DELIVERY_SHIPPING}"> Envío a domicilio</label>
          </fieldset>
          <div class="field" data-address-field hidden><label for="address">Dirección de entrega</label>
            <textarea id="address" name="address" autocomplete="street-address" maxlength="${ADDRESS_MAX_LENGTH}" rows="3"></textarea></div>
          <div class="field"><label for="notes">Notas (opcional)</label>
            <textarea id="notes" name="notes" maxlength="${NOTES_MAX_LENGTH}" rows="3"></textarea></div>
          <p class="muted field__help">No se cobra en línea: el negocio te contactará para coordinar el pago y la entrega. El envío y los impuestos se calculan al despachar.</p>
          <div class="form-actions"><button class="btn" type="button" id="empty">Vaciar</button>
            <button class="btn btn--primary" type="submit">Confirmar pedido</button></div>
        </form>
      </div>`;
    const form = el.querySelector('#checkout');
    for (const [name, value] of Object.entries(draft)) {
      if (form.elements[name]) form.elements[name].value = value;
    }
    syncDelivery();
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
    if (e.target.name === 'delivery') syncDelivery();
  });
  el.addEventListener('click', (e) => {
    const sku = e.target.dataset?.remove;
    if (sku) removeFromCart(sku);
    if (e.target.id === 'empty') clearCart();
  });
  el.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    form.setAttribute('aria-busy', 'true');
    try {
      const { items } = getCart();
      const data = Object.fromEntries(new FormData(form));
      const shipping = data.delivery === DELIVERY_SHIPPING;
      const order = await api.placeOrder({
        customer: data.customer,
        phone: data.phone,
        delivery: data.delivery,
        ...(shipping ? { address: data.address } : {}),
        notes: data.notes,
        lines: items.map((l) => ({ sku: l.sku, quantity: l.quantity })),
      });
      confirmed = true;
      clearCart();
      el.innerHTML = html`<h1 id="order-done-title" tabindex="-1">Pedido recibido</h1>
        <section class="panel" aria-labelledby="order-done-title">
          <p>Número de pedido: <strong class="mono">${order.id}</strong> · Total: <strong>${formatMoney(order.total)}</strong></p>
          <p>Estado: ${pill(PENDING_LABEL)}</p>
          <p>El negocio se pondrá en contacto contigo al teléfono que indicaste para coordinar el pago y la entrega. Guarda tu número de pedido.</p>
          <p><a class="btn btn--primary" href="#catalogo">Seguir comprando</a></p>
        </section>`;
      el.querySelector('#order-done-title').focus();
    } catch (err) {
      toast(err.message, { error: true });
      btn.disabled = false;
      form.removeAttribute('aria-busy');
    }
  });

  paint();
}
