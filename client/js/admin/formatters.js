export { formatMoney } from '../format.js';

const dateTime = new Intl.DateTimeFormat('es', { dateStyle: 'short', timeStyle: 'short' });
const PERCENT_FACTOR = 100;

export const formatDateTime = (iso) => dateTime.format(new Date(iso));

/** +5 para entradas, −3 para salidas (con el signo menos tipográfico). */
export const formatDelta = (delta) => (delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`);

/** Margen sobre el precio, igual que el que calcula el servidor. */
export function marginPercent(price, cost) {
  if (!Number.isFinite(price) || price === 0) return 0;
  return Math.round(((price - cost) / price) * PERCENT_FACTOR);
}

export const formatPercent = (value) => `${value}%`;

const NO_MARGIN_TEXT = '—';

/** Margen para mostrar en vivo: «—» si el precio no es un número válido, es 0 o es menor que el costo. */
export function formatMargin(price, cost) {
  if (!Number.isFinite(price) || price <= 0 || price < cost) return NO_MARGIN_TEXT;
  return formatPercent(marginPercent(price, cost));
}
