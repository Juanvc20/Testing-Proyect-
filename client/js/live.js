/**
 * Conexión en vivo con el servidor (SSE). Una sola conexión compartida por toda la página.
 * El navegador reintenta solo; si el servidor la cierra del todo, se reabre aquí.
 */
const EVENTS_URL = '/api/events';
const RECONNECT_DELAY_MS = 3000;
export const LIVE_EVENT_TYPES = Object.freeze(['stock.changed', 'price.changed', 'catalog.changed', 'usedVehicle.changed', 'order.changed', 'vehicleRequest.changed']);
export const LIVE_STATUS = Object.freeze({ ONLINE: 'online', OFFLINE: 'offline' });

const eventListeners = new Set();
const statusListeners = new Set();
let source = null;
let reconnectTimer = null;
let status = LIVE_STATUS.OFFLINE;

/**
 * Escucha los eventos en vivo: `listener({ type, data })`.
 * Abre la conexión con el primer oyente y la cierra cuando se va el último.
 * Devuelve la función para darse de baja.
 */
export function subscribeLive(listener) {
  if (typeof listener !== 'function') throw new TypeError('subscribeLive necesita una función');
  eventListeners.add(listener);
  connect();
  return () => {
    eventListeners.delete(listener);
    if (eventListeners.size === 0) disconnect();
  };
}

/** Avisa de los cambios de conexión; llama al oyente al momento con el estado actual. */
export function onLiveStatus(listener) {
  if (typeof listener !== 'function') throw new TypeError('onLiveStatus necesita una función');
  statusListeners.add(listener);
  listener(status);
  return () => { statusListeners.delete(listener); };
}

function connect() {
  if (source) return;
  source = new EventSource(EVENTS_URL);
  source.addEventListener('open', () => setStatus(LIVE_STATUS.ONLINE));
  source.addEventListener('error', handleConnectionError);
  for (const type of LIVE_EVENT_TYPES) source.addEventListener(type, (event) => dispatch(type, event));
}

function disconnect() {
  clearTimeout(reconnectTimer);
  source?.close();
  source = null;
  setStatus(LIVE_STATUS.OFFLINE);
}

function handleConnectionError() {
  setStatus(LIVE_STATUS.OFFLINE);
  if (source?.readyState !== EventSource.CLOSED) return; // el navegador reintenta por su cuenta
  source = null;
  reconnectTimer = setTimeout(() => { if (eventListeners.size > 0) connect(); }, RECONNECT_DELAY_MS);
}

function dispatch(type, event) {
  let data;
  try {
    data = JSON.parse(event.data);
  } catch (error) {
    console.error(`Evento en vivo ${type} con datos ilegibles:`, error);
    return;
  }
  for (const listener of [...eventListeners]) {
    try {
      listener({ type, data });
    } catch (error) {
      console.error(`Falló un oyente del evento en vivo ${type}:`, error);
    }
  }
}

function setStatus(next) {
  if (next === status) return;
  status = next;
  for (const listener of [...statusListeners]) listener(status);
}
