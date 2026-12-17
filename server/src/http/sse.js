import { LIVE_EVENTS } from '../domain/liveEvents.js';

const RECONNECT_DELAY_MS = 3000;
export const HEARTBEAT_INTERVAL_MS = 25_000;

const STREAM_HEADERS = Object.freeze({
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no', // evita que un proxy inverso retenga el flujo
});

const ADMIN_ONLY_EVENTS = new Set([LIVE_EVENTS.ORDER_CHANGED, LIVE_EVENTS.VEHICLE_REQUEST_CHANGED]);

/**
 * Sin sesión, `stock.changed` no revela el motivo ni la cantidad del movimiento (p. ej. ventas) y
 * `order.changed` y `vehicleRequest.changed` no se envían: esa actividad es solo del administrador (devuelve `null`).
 */
function visibleTo(isAdmin, type, payload) {
  if (isAdmin) return payload;
  if (ADMIN_ONLY_EVENTS.has(type)) return null;
  if (type !== LIVE_EVENTS.STOCK_CHANGED) return payload;
  const { delta, reason, ...publicPayload } = payload;
  return publicPayload;
}

/**
 * Handler de GET /api/events: mantiene la conexión abierta y reenvía los eventos del bus.
 * Formato por evento: `event: <tipo>\ndata: <json>\n\n`.
 *
 * Con `auth`, una conexión abierta con sesión de administrador deja de serlo en cuanto la sesión se
 * revoca (logout) o caduca: se cierra el flujo y el cliente, al reconectar, recibe la vista pública.
 */
export function createEventStreamHandler(events, { heartbeatMs = HEARTBEAT_INTERVAL_MS, auth = null } = {}) {
  return (req, res) => {
    res.writeHead(200, STREAM_HEADERS);
    res.write(`retry: ${RECONNECT_DELAY_MS}\n\n`);
    res.flushHeaders?.();

    const openedAsAdmin = Boolean(res.locals?.admin);
    const session = openedAsAdmin && auth ? auth.sessionOf(res.locals.sessionToken) : null;
    const sessionStillValid = () => !auth || !openedAsAdmin || Boolean(auth.sessionOf(res.locals.sessionToken));

    let closed = false;
    let unsubscribe = () => {};
    let unsubscribeRevocations = () => {};
    let heartbeat = null;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      unsubscribeRevocations();
    };
    const endStream = () => {
      close();
      res.end?.();
    };

    unsubscribe = events.subscribe(({ type, payload }) => {
      if (!sessionStillValid()) {
        endStream();
        return;
      }
      const visible = visibleTo(openedAsAdmin, type, payload);
      if (visible === null) return;
      res.write(`event: ${type}\ndata: ${JSON.stringify(visible)}\n\n`);
    });
    if (session) {
      unsubscribeRevocations = auth.onRevoked((jti) => {
        if (jti === session.jti) endStream();
      });
    }
    heartbeat = setInterval(() => {
      if (!sessionStillValid()) {
        endStream();
        return;
      }
      res.write(': latido\n\n');
    }, heartbeatMs);
    heartbeat.unref?.();

    req.on('close', close);
  };
}
