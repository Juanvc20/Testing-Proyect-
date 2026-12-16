import { api } from '../api.js';
import { html, raw, formatMoney } from '../format.js';
import { getCart, setQuantity, removeFromCart, clearCart, onCartChange, MAX_LINE_QUANTITY } from '../cart.js';
import { toast, pill } from '../components/ui.js';
import { refreshSession, isCustomerSession, getSession } from '../session.js';

const DELIVERY_SHIPPING = 'envio';
const ADDRESS_MAX_LENGTH = 200;
const NOTES_MAX_LENGTH = 300;
const PENDING_LABEL = 'Pendiente';
const HTTP_UNAUTHORIZED = 401;
const LOGIN_LINK = '/login.html?next=carrito';

/** Bloque del resumen que sustituye al formulario cuando quien mira no puede comprar. */
const loginNotice = () => html`
  <p class="account-notice" role="status">Para comprar necesitas una cuenta de cliente. Tu carrito se conserva: inicia sesión o crea tu cuenta y vuelve aquí.</p>
  <p><a class="btn btn--primary" href="${LOGIN_LINK}">Iniciar sesión o crear cuenta</a></p>`;

const adminNotice = (profile) => html`
  <p class="account-notice" role="status">Tienes una sesión de administración (${profile.displayName ?? profile.email}). Las cuentas de administración no pueden comprar: cierra sesión y entra con una cuenta de cliente.</p>
  <p><a class="btn" href="/admin/">Ir al panel</a></p>`;

/** Datos de contacto que salen de la cuenta: se muestran como texto, no se piden otra vez. */
const accountSummary = (profile) => html`
  <p class="account-contact">Pedido a nombre de <strong>${profile.name}</strong> · <span class="mono">${profile.phone}</span>
    <a href="#cuenta">Editar mis datos</a></p>`;

const checkoutFields = () => html`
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
    <button class="btn btn--primary" type="submit">Confirmar pedido</button></div>`;

/** Carrito: ajustar cantidades y confirmar el pedido (requiere cuenta de cliente; descuenta stock y nace pendiente). */
export async function render(el) {
  const readDraft = () => {
    const form = el.querySelector('#checkout');
    return form ? Object.fromEntries(new FormData(form)) : {};
  };

  const syncDelivery = () => {
    const form = el.querySelector('#checkout');
    if (!form?.elements.delivery) return;
    const shipping = form.elements.delivery.value === DELIVERY_SHIPPING;
    form.querySelector('[data-address-field]').hidden = !shipping;
    form.elements.address.required = shipping;
  };

  /** Formulario de compra, aviso de inicio de sesión o aviso de administración, según la sesión. */
  const checkoutBody = () => {
    const session = getSession();
    if (isCustomerSession(session)) return html`${raw(accountSummary(session.profile))}${raw(checkoutFields())}`;
    return session ? adminNotice(session.profile) : loginNotice();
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
          ${raw(checkoutBody())}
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
    if (!btn) return;
    btn.disabled = true;
    form.setAttribute('aria-busy', 'true');
    try {
      const { items } = getCart();
      const data = Object.fromEntries(new FormData(form));
      const shipping = data.delivery === DELIVERY_SHIPPING;
      // Nombre y teléfono salen de la cuenta en el servidor: aquí solo van entrega, dirección y notas.
      const order = await api.placeOrder({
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
          <p>El negocio se pondrá en contacto contigo al teléfono de tu cuenta para coordinar el pago y la entrega. Puedes seguir el pedido en <a href="#cuenta">Mi cuenta</a>.</p>
          <p><a class="btn btn--primary" href="#catalogo">Seguir comprando</a></p>
        </section>`;
      el.querySelector('#order-done-title').focus();
    } catch (err) {
      toast(err.message, { error: true });
      btn.disabled = false;
      form.removeAttribute('aria-busy');
      if (err.status === HTTP_UNAUTHORIZED) {
        await refreshSession(); // la sesión caducó o se cortó: se muestra el aviso en vez del formulario
        paint();
      }
    }
  });

  await refreshSession();
  paint();
}
