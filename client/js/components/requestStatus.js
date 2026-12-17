import { html, raw } from '../format.js';

/** Estado de una solicitud de compra de vehículo: texto y color (nunca solo color). */
const REQUEST_STATUS = Object.freeze({
  recibida: { label: 'Recibida', tone: 'info' },
  contactada: { label: 'Contactada', tone: 'warn' },
  cerrada: { label: 'Cerrada', tone: 'ok' },
  descartada: { label: 'Descartada', tone: 'mute' },
});

/** Solicitudes en las que el negocio todavía no ha terminado: no se puede enviar otra por el mismo vehículo. */
export const OPEN_REQUEST_STATUSES = Object.freeze(['recibida', 'contactada']);

export const requestStatusLabel = (status) => REQUEST_STATUS[status]?.label ?? status;

export const requestStatusPill = (status) => {
  const { label, tone } = REQUEST_STATUS[status] ?? { label: status, tone: 'mute' };
  return raw(html`<span class="pill pill--${tone}">${label}</span>`);
};

/** «Toyota Corolla 2017» a partir de la copia del vehículo que guarda la solicitud. */
export const requestVehicleName = ({ brand, model, year }) => `${brand} ${model} ${year}`;
