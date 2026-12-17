/** Textos y transiciones de las solicitudes de compra de vehículos (reflejan las del servidor, que es quien decide). */
export const REQUEST_STATUS_LABELS = Object.freeze({
  recibida: 'Recibida',
  contactada: 'Contactada',
  cerrada: 'Cerrada',
  descartada: 'Descartada',
});

export const NEXT_REQUEST_STATUSES = Object.freeze({
  recibida: Object.freeze(['contactada', 'cerrada', 'descartada']),
  contactada: Object.freeze(['cerrada', 'descartada']),
  cerrada: Object.freeze([]),
  descartada: Object.freeze([]),
});

export const NEW_REQUEST_STATUS = 'recibida';

export const requestStatusLabel = (status) => REQUEST_STATUS_LABELS[status] ?? status;

/** Estados que ofrece el selector de una solicitud: el actual y los que el servidor permite desde él. */
export const selectableStatuses = (status) => [status, ...(NEXT_REQUEST_STATUSES[status] ?? [])];

/** Número para un enlace `tel:`: conserva el + inicial y los dígitos. */
export const telHref = (phone) => `tel:${phone.replace(/(?!^\+)\D/g, '')}`;
