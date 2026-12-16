const money = new Intl.NumberFormat('es', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('es', { day: '2-digit', month: 'short', year: 'numeric' });

const mileage = new Intl.NumberFormat('es-US');

export const formatMileage = (miles) => `${mileage.format(Number(miles) || 0)} mi`;
export const formatMoney = (n) => money.format(Number(n) || 0);
/** Importe, o «—» si el servidor lo redactó (el vendedor no recibe costos) o no viene. */
export const formatMoneyOrDash = (n) => (Number.isFinite(n) ? money.format(n) : '—');
export const formatDate = (iso) => date.format(new Date(iso));

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);

/**
 * Plantilla HTML con escape automático: html`<p>${texto}</p>`.
 * Para insertar HTML ya construido, envolverlo con raw().
 */
export function html(strings, ...values) {
  return strings.reduce((out, s, i) => {
    if (i === 0) return s;
    const v = values[i - 1];
    return out + toHtml(v) + s;
  }, '');
}
export const raw = (s) => ({ __html: String(s) });
function toHtml(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(toHtml).join('');
  if (typeof v === 'object' && '__html' in v) return v.__html;
  return escapeHtml(v);
}
