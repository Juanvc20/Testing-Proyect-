import { api } from '../api.js';
import { html, raw, formatMoney, formatDate } from '../format.js';
import { toast } from '../components/ui.js';
import { requestStatusPill, requestVehicleName } from '../components/requestStatus.js';
import { refreshSession, signOut, isCustomerSession, getSession } from '../session.js';

const PHONE_PATTERN = String.raw`[0-9+\-\(\) ]{7,20}`;
const PASSWORD_MIN_LENGTH = 10;
const MISMATCH_MESSAGE = 'Las contraseñas no coinciden';
const NO_VALUE = '—';

/** Estado del pedido: color y texto (nunca solo color). */
const STATUS = Object.freeze({
  pendiente: { label: 'Pendiente', tone: 'warn' },
  pagado: { label: 'Pagado', tone: 'info' },
  enviado: { label: 'Enviado', tone: 'info' },
  entregado: { label: 'Entregado', tone: 'ok' },
  cancelado: { label: 'Cancelado', tone: 'bad' },
});
const DELIVERY = Object.freeze({ recogida: 'Recogida en la tienda', envio: 'Envío a domicilio' });

const statusPill = (status) => {
  const { label, tone } = STATUS[status] ?? { label: status, tone: 'mute' };
  return html`<span class="pill pill--${tone}">${label}</span>`;
};

const loginNotice = () => html`
  <div class="section-head"><div><div class="eyebrow">Tienda</div><h1>Mi cuenta</h1></div></div>
  <p class="account-notice" role="status">Inicia sesión para ver tus datos y tus pedidos.</p>
  <p><a class="btn btn--primary" href="/login.html?next=cuenta">Iniciar sesión o crear cuenta</a></p>`;

const adminNotice = () => html`
  <div class="section-head"><div><div class="eyebrow">Tienda</div><h1>Mi cuenta</h1></div></div>
  <p class="account-notice" role="status">Tienes una sesión de administración: no tiene «Mi cuenta» ni puede comprar. Entra con una cuenta de cliente para eso.</p>
  <p><a class="btn" href="/admin/">Ir al panel</a></p>`;

const orderCard = (order) => html`
  <article class="order-card">
    <details class="order-card__details">
      <summary class="order-card__summary">
        <span class="mono">${order.id}</span>
        <span class="muted">${formatDate(order.date)}</span>
        ${raw(statusPill(order.status))}
        <span class="num order-card__total">${formatMoney(order.total)}</span>
      </summary>
      <div class="order-card__body">
        <ul class="order-card__lines">
          ${order.lines.map((line) => raw(html`
            <li class="order-card__line"><span>${line.name} <span class="mono muted">${line.sku}</span></span>
              <span class="num">${line.quantity} × ${formatMoney(line.unitPrice)}</span></li>`))}
        </ul>
        <dl class="order-card__facts">
          <div><dt>Entrega</dt><dd>${DELIVERY[order.delivery] ?? NO_VALUE}</dd></div>
          ${order.address ? raw(html`<div><dt>Dirección</dt><dd>${order.address}</dd></div>`) : ''}
          ${order.notes ? raw(html`<div><dt>Notas</dt><dd>${order.notes}</dd></div>`) : ''}
          <div><dt>Pago</dt><dd>${order.paid ? 'Pago registrado' : 'Pendiente de pago'}</dd></div>
        </dl>
      </div>
    </details>
  </article>`;

const ordersList = (orders) => (orders.length
  ? html`${orders.map((order) => raw(orderCard(order)))}`
  : html`<p class="muted">Todavía no tienes pedidos. <a href="#catalogo">Ir al catálogo</a></p>`);

const vehicleRequestItem = (request) => html`
  <li class="request-card">
    <div class="request-card__head">
      <strong class="request-card__vehicle">${requestVehicleName(request.vehicle)}</strong>
      ${requestStatusPill(request.status)}
    </div>
    <p class="request-card__meta"><span class="mono">${request.id}</span> · <span class="mono">${request.sku}</span> · <span class="muted">${formatDate(request.createdAt)}</span></p>
    ${request.message ? raw(html`<p class="request-card__message">«${request.message}»</p>`) : ''}
  </li>`;

const vehicleRequestsList = (requests) => (requests.length
  ? html`<ul class="request-list">${requests.map((request) => raw(vehicleRequestItem(request)))}</ul>`
  : html`<p class="muted">Todavía no has pedido ningún vehículo. <a href="#usados">Ver vehículos usados</a></p>`);

const accountPage = (profile) => html`
  <div class="section-head">
    <div><div class="eyebrow">Tienda</div><h1>Mi cuenta</h1></div>
    <button class="btn" type="button" data-account-signout>Cerrar sesión</button>
  </div>
  <div class="two-col">
    <form class="panel" data-account-profile aria-labelledby="account-profile-title">
      <h2 id="account-profile-title">Mis datos</h2>
      <p class="muted">Correo: <strong>${profile.email}</strong> (no se puede cambiar)</p>
      <div class="field"><label for="account-name">Nombre</label>
        <input class="field__tel" type="text" id="account-name" name="name" value="${profile.name}" required maxlength="100" autocomplete="name"></div>
      <div class="field"><label for="account-phone">Teléfono</label>
        <input class="field__tel" type="tel" id="account-phone" name="phone" value="${profile.phone}" required minlength="7" maxlength="20"
          pattern="${PHONE_PATTERN}" inputmode="tel" autocomplete="tel"></div>
      <p class="account-feedback" role="status" data-account-feedback="profile" hidden></p>
      <div class="form-actions"><button class="btn btn--primary" type="submit">Guardar datos</button></div>
    </form>
    <form class="panel" data-account-password aria-labelledby="account-password-title">
      <h2 id="account-password-title">Cambiar contraseña</h2>
      <div class="field"><label for="account-current">Contraseña actual</label>
        <input class="field__tel" type="password" id="account-current" name="currentPassword" required maxlength="256" autocomplete="current-password"></div>
      <div class="field"><label for="account-new">Contraseña nueva</label>
        <input class="field__tel" type="password" id="account-new" name="newPassword" required minlength="${PASSWORD_MIN_LENGTH}" maxlength="256" autocomplete="new-password">
        <span class="field__help muted">Mínimo ${PASSWORD_MIN_LENGTH} caracteres.</span></div>
      <div class="field"><label for="account-repeat">Repetir contraseña nueva</label>
        <input class="field__tel" type="password" id="account-repeat" name="repeat" required minlength="${PASSWORD_MIN_LENGTH}" maxlength="256" autocomplete="new-password"></div>
      <p class="account-feedback" role="status" data-account-feedback="password" hidden></p>
      <div class="form-actions"><button class="btn btn--primary" type="submit">Cambiar contraseña</button></div>
    </form>
  </div>
  <section class="panel" aria-labelledby="account-orders-title">
    <h2 id="account-orders-title">Mis pedidos</h2>
    <div data-account-orders><p class="loading">Cargando…</p></div>
  </section>
  <section class="panel" aria-labelledby="account-requests-title">
    <h2 id="account-requests-title">Mis solicitudes de vehículos</h2>
    <div data-account-requests aria-live="polite"><p class="loading">Cargando…</p></div>
  </section>`;

/** Mi cuenta: datos editables, cambio de contraseña, cierre de sesión y pedidos con su estado. */
export async function render(el, params, { navigate, isCurrent }) {
  await refreshSession();
  if (!isCurrent()) return;
  const session = getSession();
  if (!isCustomerSession(session)) {
    el.innerHTML = session ? adminNotice() : loginNotice();
    return;
  }

  el.innerHTML = accountPage(session.profile);
  const ordersBox = el.querySelector('[data-account-orders]');
  const requestsBox = el.querySelector('[data-account-requests]');
  const feedback = (name) => el.querySelector(`[data-account-feedback="${name}"]`);
  const say = (name, message, { error = false } = {}) => {
    const box = feedback(name);
    box.textContent = message;
    box.classList.toggle('account-feedback--error', error);
    box.hidden = false;
  };

  const loadOrders = async () => {
    try {
      ordersBox.innerHTML = ordersList(await api.myOrders());
    } catch (error) {
      console.error('No se pudieron cargar los pedidos:', error);
      ordersBox.innerHTML = html`<p class="notice">No se pudieron cargar tus pedidos: ${error.message}</p>`;
    }
  };

  const loadVehicleRequests = async () => {
    try {
      requestsBox.innerHTML = vehicleRequestsList(await api.myVehicleRequests());
    } catch (error) {
      console.error('No se pudieron cargar las solicitudes de vehículos:', error);
      requestsBox.innerHTML = html`<p class="notice">No se pudieron cargar tus solicitudes: ${error.message}</p>`;
    }
  };

  const busy = async (form, task) => {
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    form.setAttribute('aria-busy', 'true');
    try {
      await task();
    } finally {
      submit.disabled = false;
      form.removeAttribute('aria-busy');
    }
  };

  const repeat = el.querySelector('#account-repeat');
  const newPassword = el.querySelector('#account-new');
  const checkRepeat = () => repeat.setCustomValidity(repeat.value === newPassword.value ? '' : MISMATCH_MESSAGE);
  newPassword.addEventListener('input', checkRepeat);
  repeat.addEventListener('input', checkRepeat);

  el.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const data = Object.fromEntries(new FormData(form));
    if (form.matches('[data-account-profile]')) {
      try {
        await busy(form, async () => {
          const profile = await api.updateProfile({ name: data.name.trim(), phone: data.phone.trim() });
          await refreshSession();
          say('profile', 'Datos guardados.');
          toast(`Datos guardados, ${profile.name}`);
        });
      } catch (error) {
        console.error('No se pudieron guardar los datos:', error);
        say('profile', error.message, { error: true });
      }
    } else if (form.matches('[data-account-password]')) {
      try {
        await busy(form, async () => {
          await api.changePassword(data.currentPassword, data.newPassword);
          form.reset();
          say('password', 'Contraseña cambiada. Las demás sesiones abiertas se cerraron.');
        });
      } catch (error) {
        console.error('No se pudo cambiar la contraseña:', error);
        say('password', error.message, { error: true });
      }
    }
  });

  el.addEventListener('click', async (event) => {
    if (!event.target.closest('[data-account-signout]')) return;
    try {
      await signOut();
      toast('Sesión cerrada');
      navigate('tienda');
    } catch (error) {
      console.error('No se pudo cerrar la sesión:', error);
      toast(error.message, { error: true });
    }
  });

  await Promise.all([loadOrders(), loadVehicleRequests()]);
}
