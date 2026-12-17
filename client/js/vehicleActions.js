import { api } from './api.js';
import { html, raw, formatMoney, formatMileage, formatDate } from './format.js';
import { toast } from './components/ui.js';
import { statusPill } from './views/used.js';
import { unavailableReason } from './components/vehicleAvailability.js';
import { requestStatusPill, OPEN_REQUEST_STATUSES, requestVehicleName } from './components/requestStatus.js';
import { refreshSession, getSession, isCustomerSession } from './session.js';

const HTTP_NOT_FOUND = 404;
const HTTP_UNAUTHORIZED = 401;
const MESSAGE_MAX_LENGTH = 300;
const LOGIN_LINK = '/login.html?next=usados';
const AVAILABLE = 'disponible';

const loadingBlock = (text) => html`<p class="loading">${text}</p>`;

const gone = () => html`<p class="account-notice" role="status">Este vehículo ya no está disponible en la tienda (puede haberse vendido o retirado).</p>`;

const failure = (error) => html`<p class="notice">No se pudo completar: ${error.message}. Vuelve a intentarlo en unos segundos.</p>`;

const vehicleFacts = (vehicle) => html`
  <dl class="vehicle-facts">
    <div class="vehicle-facts__item"><dt>Marca</dt><dd>${vehicle.brand}</dd></div>
    <div class="vehicle-facts__item"><dt>Modelo</dt><dd>${vehicle.model}</dd></div>
    <div class="vehicle-facts__item"><dt>Año</dt><dd>${vehicle.year}</dd></div>
    <div class="vehicle-facts__item"><dt>Millaje</dt><dd>${formatMileage(vehicle.mileage)}</dd></div>
    <div class="vehicle-facts__item"><dt>Precio</dt><dd>${formatMoney(vehicle.price)}</dd></div>
    <div class="vehicle-facts__item"><dt>Estado del vehículo</dt><dd>${statusPill(vehicle.status)}</dd></div>
  </dl>`;

const requestSummary = (request) => html`
  <p class="vehicle-request">
    <span class="mono">${request.id}</span>
    <span class="muted">${formatDate(request.createdAt)}</span>
    ${requestStatusPill(request.status)}
  </p>
  ${request.message ? raw(html`<p class="vehicle-request__message">«${request.message}»</p>`) : ''}`;

const loginNotice = () => html`
  <p class="account-notice" role="status">Para enviar una solicitud de compra necesitas una cuenta de cliente. Es gratis y solo toma un minuto.</p>
  <p><a class="btn btn--primary" href="${LOGIN_LINK}">Iniciar sesión o crear cuenta</a></p>`;

const adminNotice = (profile) => html`
  <p class="account-notice" role="status">Tienes una sesión de administración (${profile.displayName ?? profile.email}). Las cuentas de administración no pueden solicitar compras: cierra sesión y entra con una cuenta de cliente.</p>
  <p><a class="btn" href="/admin/">Ir al panel</a></p>`;

/** Contenido de «Ver estado»: datos del vehículo y, si el cliente ya pidió este vehículo, el estado de su solicitud. */
function statusBody(vehicle, session, requests) {
  let mine;
  if (isCustomerSession(session)) {
    mine = requests.length
      ? html`<h3 class="vehicle-dialog__subtitle">Tu solicitud</h3>${raw(requests.map((request) => requestSummary(request)).join(''))}`
      : html`<h3 class="vehicle-dialog__subtitle">Tu solicitud</h3><p class="muted">Todavía no has enviado una solicitud de compra por este vehículo.</p>`;
  } else if (!session) {
    mine = html`<p class="muted">¿Quieres comprarlo? <a href="${LOGIN_LINK}">Inicia sesión</a> para enviar una solicitud y seguir su estado.</p>`;
  } else {
    mine = '';
  }
  return html`
    ${raw(vehicleFacts(vehicle))}
    <p class="vehicle-dialog__description">${vehicle.description}</p>
    ${raw(mine)}`;
}

/** Formulario de «Quiero comprarlo» con el resumen del vehículo y el mensaje opcional. */
const buyForm = (vehicle) => html`
  <p class="vehicle-dialog__lead">Vas a pedir <strong>${vehicle.brand} ${vehicle.model} ${vehicle.year}</strong> · ${formatMoney(vehicle.price)} · <span class="mono">${vehicle.sku}</span>.</p>
  <div class="field">
    <label for="vehicle-buy-message">Mensaje para el negocio (opcional)</label>
    <textarea id="vehicle-buy-message" name="message" rows="4" maxlength="${MESSAGE_MAX_LENGTH}" aria-describedby="vehicle-buy-help vehicle-buy-count"></textarea>
    <span class="field__help muted" id="vehicle-buy-help">Por ejemplo, cuándo te gustaría verlo. Máximo ${MESSAGE_MAX_LENGTH} caracteres.</span>
    <span class="field__help muted vehicle-dialog__count" id="vehicle-buy-count" data-vehicle-buy-count>0 de ${MESSAGE_MAX_LENGTH} caracteres</span>
  </div>
  <p class="muted field__help">No se cobra en línea: el negocio te contactará al teléfono de tu cuenta para coordinar. Enviar la solicitud no reserva el vehículo.</p>
  <p class="notice vehicle-dialog__error" role="alert" data-vehicle-buy-error hidden></p>`;

/**
 * «Ver estado» y «Quiero comprarlo» de las tarjetas de «Vehículos usados». Los diálogos viven en index.html;
 * las tarjetas solo llevan botones con `data-vehicle-action` y `data-vehicle-sku`. Una sola llamada al arrancar.
 */
export function mountVehicleActions(root = document) {
  const statusDialog = root.querySelector('[data-vehicle-status-dialog]');
  const buyDialog = root.querySelector('[data-vehicle-buy-dialog]');
  if (!statusDialog || !buyDialog) throw new Error('Faltan en el HTML los diálogos de vehículos usados');

  const statusTitle = statusDialog.querySelector('#vehicle-status-title');
  const statusBodyBox = statusDialog.querySelector('[data-vehicle-status-body]');
  const buyFormElement = buyDialog.querySelector('[data-vehicle-buy-form]');
  const buyTitle = buyDialog.querySelector('#vehicle-buy-title');
  const buyBodyBox = buyDialog.querySelector('[data-vehicle-buy-body]');
  const buySubmit = buyDialog.querySelector('[data-vehicle-buy-submit]');
  const buyCancel = buyDialog.querySelector('[data-vehicle-buy-cancel]');

  /** Qué botón abrió cada diálogo, para devolverle el foco al cerrar (o a su gemelo si la tarjeta se repintó). */
  const openers = new Map();
  const remember = (dialog, trigger, sku, action) => openers.set(dialog, { trigger, sku, action });
  const restoreFocus = (dialog) => {
    const opener = openers.get(dialog);
    openers.delete(dialog);
    if (!opener) return;
    const target = opener.trigger?.isConnected && !opener.trigger.disabled
      ? opener.trigger
      : [...root.querySelectorAll('[data-vehicle-action]')].find((button) => button.dataset.vehicleSku === opener.sku
        && button.dataset.vehicleAction === opener.action && !button.disabled);
    (target ?? root.getElementById?.('view') ?? root.querySelector('#view'))?.focus();
  };

  for (const dialog of [statusDialog, buyDialog]) {
    dialog.addEventListener('close', () => restoreFocus(dialog));
    for (const closeButton of dialog.querySelectorAll('[data-vehicle-dialog-close]')) closeButton.addEventListener('click', () => dialog.close());
  }

  const setBusy = (box, busy) => box.setAttribute('aria-busy', String(busy));

  // ---------- Ver estado ----------
  async function openStatus(sku, trigger) {
    remember(statusDialog, trigger, sku, 'status');
    statusTitle.textContent = 'Estado del vehículo';
    statusBodyBox.innerHTML = loadingBlock('Consultando el estado…');
    setBusy(statusBodyBox, true);
    statusDialog.showModal();
    try {
      await refreshSession();
      const session = getSession();
      const [vehicle, mine] = await Promise.all([
        api.usedVehicle(sku),
        isCustomerSession(session) ? api.myVehicleRequests() : Promise.resolve([]),
      ]);
      statusTitle.textContent = `${vehicle.brand} ${vehicle.model} ${vehicle.year}`;
      statusBodyBox.innerHTML = statusBody(vehicle, session, mine.filter((request) => request.sku === vehicle.sku));
    } catch (error) {
      console.error(`No se pudo consultar el estado de ${sku}:`, error);
      statusBodyBox.innerHTML = error.status === HTTP_NOT_FOUND ? gone() : failure(error);
    } finally {
      setBusy(statusBodyBox, false);
    }
    statusTitle.focus();
  }

  // ---------- Quiero comprarlo ----------
  let buying = null; // { sku }

  const showBuyNotice = (markup, { cancelLabel = 'Cerrar' } = {}) => {
    buyBodyBox.innerHTML = markup;
    buySubmit.hidden = true;
    buyCancel.textContent = cancelLabel;
  };

  async function openBuy(sku, trigger) {
    remember(buyDialog, trigger, sku, 'buy');
    buying = { sku };
    buyTitle.textContent = 'Quiero comprarlo';
    buyBodyBox.innerHTML = loadingBlock('Preparando la solicitud…');
    setBusy(buyBodyBox, true);
    buySubmit.hidden = true;
    buySubmit.disabled = false;
    buyCancel.textContent = 'Cancelar';
    buyDialog.showModal();
    try {
      await refreshSession();
      const session = getSession();
      const vehicle = await api.usedVehicle(sku);
      buyTitle.textContent = `Quiero comprarlo: ${vehicle.brand} ${vehicle.model} ${vehicle.year}`;
      if (!session) {
        showBuyNotice(loginNotice());
      } else if (!isCustomerSession(session)) {
        showBuyNotice(adminNotice(session.profile));
      } else {
        const open = (await api.myVehicleRequests()).find((request) => request.sku === vehicle.sku && OPEN_REQUEST_STATUSES.includes(request.status));
        const reason = unavailableReason(vehicle.status);
        if (open) {
          showBuyNotice(html`<p class="account-notice" role="status">Ya enviaste una solicitud por este vehículo. El negocio te contactará pronto.</p>${raw(requestSummary(open))}`);
        } else if (vehicle.status !== AVAILABLE) {
          showBuyNotice(html`<p class="account-notice" role="status">${reason ?? 'Este vehículo no admite solicitudes ahora mismo.'}</p>`);
        } else {
          buyBodyBox.innerHTML = buyForm(vehicle);
          buySubmit.hidden = false;
        }
      }
    } catch (error) {
      console.error(`No se pudo preparar la solicitud de ${sku}:`, error);
      showBuyNotice(error.status === HTTP_NOT_FOUND ? gone() : failure(error));
    } finally {
      setBusy(buyBodyBox, false);
    }
    (buyBodyBox.querySelector('textarea') ?? buyTitle).focus();
  }

  buyDialog.addEventListener('input', (event) => {
    if (!event.target.matches('textarea[name="message"]')) return;
    const counter = buyBodyBox.querySelector('[data-vehicle-buy-count]');
    if (counter) counter.textContent = `${event.target.value.length} de ${MESSAGE_MAX_LENGTH} caracteres`;
  });

  buyFormElement.addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = buyFormElement.elements.namedItem('message')?.value.trim() ?? '';
    const errorBox = buyBodyBox.querySelector('[data-vehicle-buy-error]');
    if (!buying || buySubmit.hidden || !errorBox) return;
    errorBox.hidden = true;
    buySubmit.disabled = true;
    setBusy(buyBodyBox, true);
    try {
      const sent = await api.requestVehicle(buying.sku, message);
      buyTitle.textContent = 'Solicitud enviada';
      showBuyNotice(html`
        <p class="vehicle-dialog__done" role="status">Recibimos tu solicitud por <strong>${requestVehicleName(sent.vehicle)}</strong>.</p>
        ${raw(requestSummary(sent))}
        <p>El negocio se pondrá en contacto contigo al teléfono de tu cuenta. Puedes seguir su estado en <a href="#cuenta" data-vehicle-dialog-link>Mi cuenta</a>.</p>`);
      buyBodyBox.querySelector('[data-vehicle-dialog-link]')?.addEventListener('click', () => buyDialog.close());
      toast(`Solicitud ${sent.id} enviada`);
      buyTitle.focus();
    } catch (error) {
      console.error(`No se pudo enviar la solicitud de ${buying.sku}:`, error);
      if (error.status === HTTP_UNAUTHORIZED) {
        await refreshSession();
        showBuyNotice(loginNotice());
        return;
      }
      errorBox.textContent = error.message;
      errorBox.hidden = false;
      buySubmit.disabled = false;
      errorBox.closest('form')?.querySelector('textarea')?.focus();
    } finally {
      setBusy(buyBodyBox, false);
    }
  });

  const HANDLERS = Object.freeze({ status: openStatus, buy: openBuy });
  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-vehicle-action]');
    const handler = button && HANDLERS[button.dataset.vehicleAction];
    if (!handler || button.disabled) return;
    handler(button.dataset.vehicleSku, button).catch((error) => {
      console.error('Falló la acción del vehículo:', error);
      toast(error.message, { error: true });
    });
  });
}
