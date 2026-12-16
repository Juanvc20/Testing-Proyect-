/** Textos de los estados, la entrega y el método de pago de un pedido. */
export const STATUS_LABELS = Object.freeze({
  pendiente: 'Pendiente',
  pagado: 'Pagado',
  enviado: 'Enviado',
  entregado: 'Entregado',
  cancelado: 'Cancelado',
});

export const DELIVERY_LABELS = Object.freeze({ recogida: 'Recogida en tienda', envio: 'Envío a domicilio' });

/** Versión corta para la tabla. */
export const DELIVERY_SHORT_LABELS = Object.freeze({ recogida: 'Recogida', envio: 'Envío' });

export const METHOD_LABELS = Object.freeze({
  efectivo: 'Efectivo', transferencia: 'Transferencia', tarjeta: 'Tarjeta', otro: 'Otro',
});

export const NO_VALUE = '—';

export const statusLabel = (status) => STATUS_LABELS[status] ?? status;
export const deliveryLabel = (delivery) => DELIVERY_LABELS[delivery] ?? NO_VALUE;
export const deliveryShortLabel = (delivery) => DELIVERY_SHORT_LABELS[delivery] ?? NO_VALUE;
export const methodLabel = (method) => METHOD_LABELS[method] ?? method;

/** Acciones válidas para cada estado (reflejan las transiciones del servidor, que es quien decide). */
export const ACTIONS_BY_STATUS = Object.freeze({
  pendiente: Object.freeze(['order-pay', 'order-cancel']),
  pagado: Object.freeze(['order-ship', 'order-cancel']),
  enviado: Object.freeze(['order-deliver']),
  entregado: Object.freeze([]),
  cancelado: Object.freeze([]),
});

/** Número para un enlace `tel:`: conserva el + inicial y los dígitos. */
export const telHref = (phone) => `tel:${phone.replace(/(?!^\+)\D/g, '')}`;

/** ¿El pedido pasa el buscador (id, cliente o teléfono) y el filtro de estado? Función pura. */
export function matchesOrderFilter(order, { query, status }) {
  if (status && order.status !== status) return false;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const text = [order.id, order.customer, order.phone].some((value) => String(value ?? '').toLowerCase().includes(needle));
  const needleDigits = needle.replace(/\D/g, '');
  const looksLikePhone = /^[\d\s+\-()]+$/.test(needle) && needleDigits.length > 0;
  return text || (looksLikePhone && String(order.phone ?? '').replace(/\D/g, '').includes(needleDigits));
}
