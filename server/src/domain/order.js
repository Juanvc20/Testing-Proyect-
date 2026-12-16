import { ValidationError, ConflictError } from './errors.js';

/** Estados del pedido. `entregado` y `cancelado` son finales. */
export const ORDER_STATUSES = Object.freeze({
  PENDING: 'pendiente',
  PAID: 'pagado',
  SHIPPED: 'enviado',
  DELIVERED: 'entregado',
  CANCELLED: 'cancelado',
});

const ALL_STATUSES = Object.freeze(Object.values(ORDER_STATUSES));

/** Transiciones permitidas: estado actual → estados a los que puede pasar. */
const TRANSITIONS = Object.freeze({
  [ORDER_STATUSES.PENDING]: Object.freeze([ORDER_STATUSES.PAID, ORDER_STATUSES.CANCELLED]),
  [ORDER_STATUSES.PAID]: Object.freeze([ORDER_STATUSES.SHIPPED, ORDER_STATUSES.CANCELLED]),
  [ORDER_STATUSES.SHIPPED]: Object.freeze([ORDER_STATUSES.DELIVERED]),
  [ORDER_STATUSES.DELIVERED]: Object.freeze([]),
  [ORDER_STATUSES.CANCELLED]: Object.freeze([]),
});

/** Estados que el administrador fija con PATCH /status (`pagado` solo se alcanza registrando el pago). */
export const MANUAL_STATUSES = Object.freeze([
  ORDER_STATUSES.SHIPPED, ORDER_STATUSES.DELIVERED, ORDER_STATUSES.CANCELLED,
]);

/** Un pedido guardado antes de la Etapa 4 no tiene estado: se considera entregado. */
export const LEGACY_STATUS = ORDER_STATUSES.DELIVERED;

export const PAYMENT_METHODS = Object.freeze(['efectivo', 'transferencia', 'tarjeta', 'otro']);
export const DELIVERY_MODES = Object.freeze({ PICKUP: 'recogida', SHIPPING: 'envio' });

export const SHOP_ACTOR = 'cliente';
export const DEFAULT_CUSTOMER = 'Cliente de mostrador';

export const MAX_ORDER_LINES = 30;
export const MAX_LINE_QUANTITY = 50;
export const MAX_CUSTOMER_LENGTH = 100;
export const MIN_PHONE_LENGTH = 7;
export const MAX_PHONE_LENGTH = 20;
export const MAX_ADDRESS_LENGTH = 200;
export const MAX_NOTES_LENGTH = 300;
export const MAX_PAYMENT_REFERENCE_LENGTH = 60;

const PHONE_PATTERN = /^[\d\s+\-()]+$/;
const CENTS = 100;

/**
 * Valida el pedido que llega de la tienda: { customer?, phone, delivery, address?, notes?, lines }.
 * Con `account` (Etapa 6: compra con sesión de cliente) el nombre y el teléfono salen de la cuenta y se ignoran
 * los del cuerpo; el resultado lleva además `customerId`. Devuelve un objeto nuevo y normalizado.
 * @throws {ValidationError}
 */
export function validateOrderInput(input, { account = null } = {}) {
  const errors = [];
  const lines = validateLines(input?.lines, errors);
  const customer = account
    ? account.name
    : optionalText(input?.customer, 'customer', MAX_CUSTOMER_LENGTH, errors) || DEFAULT_CUSTOMER;
  const phone = account ? account.phone : validatePhone(input?.phone, errors);
  const delivery = validateDelivery(input?.delivery, errors);
  const address = validateAddress(input?.address, delivery, errors);
  const notes = optionalText(input?.notes, 'notes', MAX_NOTES_LENGTH, errors);

  if (errors.length) throw new ValidationError('El pedido tiene datos inválidos', errors);
  return { customer, phone, delivery, address, notes, lines, ...(account ? { customerId: account.id } : {}) };
}

function validateLines(rawLines, errors) {
  const lines = Array.isArray(rawLines) ? rawLines : [];
  if (!lines.length) errors.push('el pedido no tiene líneas');
  if (lines.length > MAX_ORDER_LINES) {
    errors.push(`el pedido admite como máximo ${MAX_ORDER_LINES} líneas`);
    return [];
  }
  const lineErrors = [];
  lines.forEach((line, i) => {
    if (typeof line?.sku !== 'string' || !line.sku.trim()) lineErrors.push(`línea ${i + 1}: falta sku (texto)`);
    if (!Number.isInteger(line?.quantity) || line.quantity < 1) {
      lineErrors.push(`línea ${i + 1}: quantity debe ser un entero ≥ 1`);
    } else if (line.quantity > MAX_LINE_QUANTITY) {
      lineErrors.push(`línea ${i + 1}: quantity admite como máximo ${MAX_LINE_QUANTITY}`);
    }
  });
  errors.push(...lineErrors);
  if (lineErrors.length || !lines.length) return [];

  const skus = lines.map((line) => line.sku.trim().toUpperCase());
  if (new Set(skus).size !== skus.length) {
    errors.push('hay piezas repetidas en el pedido');
    return [];
  }
  return lines.map((line, i) => ({ sku: skus[i], quantity: line.quantity }));
}

/** Valida y normaliza un teléfono (pedidos y cuentas de cliente); añade a `errors` si no es válido. */
export function validatePhone(value, errors) {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push('phone es obligatorio (texto)');
    return '';
  }
  const phone = value.trim();
  const validLength = phone.length >= MIN_PHONE_LENGTH && phone.length <= MAX_PHONE_LENGTH;
  if (!validLength || !PHONE_PATTERN.test(phone)) {
    errors.push(`phone debe tener de ${MIN_PHONE_LENGTH} a ${MAX_PHONE_LENGTH} caracteres: solo dígitos, espacios, +, - y paréntesis`);
  }
  return phone;
}

function validateDelivery(value, errors) {
  const modes = Object.values(DELIVERY_MODES);
  if (!modes.includes(value)) {
    errors.push(`delivery debe ser uno de: ${modes.join(', ')}`);
    return '';
  }
  return value;
}

function validateAddress(value, delivery, errors) {
  if (delivery !== DELIVERY_MODES.SHIPPING) return '';
  if (typeof value !== 'string' || !value.trim()) {
    errors.push('address es obligatoria cuando la entrega es por envío');
    return '';
  }
  const address = value.trim();
  if (address.length > MAX_ADDRESS_LENGTH) errors.push(`address admite como máximo ${MAX_ADDRESS_LENGTH} caracteres`);
  return address;
}

function optionalText(value, name, maxLength, errors) {
  if (value == null) return '';
  if (typeof value !== 'string') {
    errors.push(`${name} debe ser texto`);
    return '';
  }
  const text = value.trim();
  if (text.length > maxLength) errors.push(`${name} admite como máximo ${maxLength} caracteres`);
  return text;
}

export const orderTotal = (lines) =>
  Math.round(lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0) * CENTS) / CENTS;

/** Datos de un pedido nuevo de la tienda: nace `pendiente`, con su primera entrada de historial. */
export function newOrderState({ at }) {
  return {
    status: ORDER_STATUSES.PENDING,
    history: [{ status: ORDER_STATUSES.PENDING, at, actor: SHOP_ACTOR }],
    payment: null,
  };
}

/**
 * Completa un pedido leído del almacén. Los anteriores a la Etapa 4 no traen estado ni datos de
 * contacto: se tratan como `entregado`, con teléfono, entrega, dirección y notas vacíos. No migra nada.
 */
export function normalizeOrder(order) {
  return {
    ...order,
    status: order.status ?? LEGACY_STATUS,
    history: order.history ?? [],
    payment: order.payment ?? null,
    phone: order.phone ?? '',
    delivery: order.delivery ?? '',
    address: order.address ?? '',
    notes: order.notes ?? '',
  };
}

/** Lo único que recibe quien compra desde la tienda al confirmar. */
export const toOrderReceipt = ({ id, status, total }) => ({ id, status, total });

/**
 * Vista de un pedido para su dueño (cliente): sin historial interno, actores ni referencias de pago.
 * Solo indica si está pagado.
 */
export function toCustomerOrderView(order) {
  const full = normalizeOrder(order);
  return {
    id: full.id,
    date: full.date,
    lines: full.lines.map(({ sku, name, quantity, unitPrice }) => ({ sku, name, quantity, unitPrice })),
    total: full.total,
    status: full.status,
    delivery: full.delivery,
    address: full.address,
    notes: full.notes,
    paid: Boolean(full.payment),
  };
}

/**
 * ¿Puede pasar de su estado actual a `next`?
 * @throws {ConflictError}
 */
export function assertTransition(order, next) {
  const allowed = TRANSITIONS[order.status] ?? [];
  if (allowed.includes(next)) return;
  const detail = allowed.length
    ? `desde "${order.status}" solo puede pasar a: ${allowed.join(', ')}`
    : `"${order.status}" es un estado final`;
  throw new ConflictError(`El pedido ${order.id} no puede pasar a "${next}": ${detail}`);
}

/** Pedido con el nuevo estado y su entrada de historial (no modifica el original). */
export function withStatus(order, status, { at, actor }) {
  return { ...order, status, history: [...order.history, { status, at, actor }] };
}

/**
 * Valida el cuerpo de POST /orders/:id/payment: { method, reference? }.
 * @throws {ValidationError}
 */
export function validatePayment(input) {
  const errors = [];
  const method = input?.method;
  if (!PAYMENT_METHODS.includes(method)) errors.push(`method debe ser uno de: ${PAYMENT_METHODS.join(', ')}`);
  const reference = optionalText(input?.reference, 'reference', MAX_PAYMENT_REFERENCE_LENGTH, errors);
  if (errors.length) throw new ValidationError('El pago tiene datos inválidos', errors);
  return { method, reference };
}

/**
 * Valida el cuerpo de PATCH /orders/:id/status: { status } con enviado, entregado o cancelado.
 * @throws {ValidationError}
 */
export function validateManualStatus(status) {
  if (MANUAL_STATUSES.includes(status)) return status;
  const hint = status === ORDER_STATUSES.PAID ? ' (el pago se registra con POST /api/orders/:id/payment)' : '';
  throw new ValidationError(`status debe ser uno de: ${MANUAL_STATUSES.join(', ')}${hint}`);
}

/**
 * Normaliza los filtros de GET /api/orders: `status` y `q` (id, cliente o teléfono).
 * @throws {ValidationError}
 */
export function parseOrderFilters(query = {}) {
  const status = String(query.status ?? '').trim();
  if (status && !ALL_STATUSES.includes(status)) {
    throw new ValidationError('Los filtros de pedidos son inválidos', [`status debe ser uno de: ${ALL_STATUSES.join(', ')}`]);
  }
  return { status: status || null, q: String(query.q ?? '').trim().toLowerCase() };
}

const digitsOnly = (text) => text.replace(/\D/g, '');

/** ¿El pedido (ya normalizado) cumple los filtros? */
export function matchesOrderFilters(order, { status, q }) {
  if (status && order.status !== status) return false;
  if (!q) return true;
  const textMatch = [order.id, order.customer, order.phone].some((value) => value.toLowerCase().includes(q));
  const qDigits = digitsOnly(q);
  const looksLikePhone = PHONE_PATTERN.test(q) && qDigits.length > 0;
  return textMatch || (looksLikePhone && digitsOnly(order.phone).includes(qDigits));
}
