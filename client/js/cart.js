import { load, save } from './storage.js';

const KEY = 'autocore.cart';
/** Mismos topes que valida el servidor en cada pedido. */
export const MAX_LINE_QUANTITY = 50;
export const MAX_CART_LINES = 30;
const listeners = new Set();
let lines = load(KEY, []); // [{ sku, name, price, quantity, maxStock }]

function commit() {
  save(KEY, lines);
  listeners.forEach((fn) => fn(getCart()));
}

export function getCart() {
  const items = lines.map((l) => ({ ...l }));
  return {
    items,
    units: items.reduce((s, l) => s + l.quantity, 0),
    subtotal: Math.round(items.reduce((s, l) => s + l.quantity * l.price, 0) * 100) / 100,
  };
}

/** Añade una pieza; nunca supera el stock disponible ni los topes del pedido. Devuelve false si ya está al máximo. */
export function addToCart(part, quantity = 1) {
  const line = lines.find((l) => l.sku === part.sku);
  const current = line?.quantity ?? 0;
  if (!line && lines.length >= MAX_CART_LINES) return false;
  const next = Math.min(current + quantity, part.stock, MAX_LINE_QUANTITY);
  if (next === current) return false;
  if (line) line.quantity = next;
  else lines.push({ sku: part.sku, name: part.name, fitment: part.fitment, price: part.price, quantity: next, maxStock: part.stock });
  commit();
  return true;
}

export function setQuantity(sku, quantity) {
  const line = lines.find((l) => l.sku === sku);
  if (!line) return;
  line.quantity = Math.max(1, Math.min(quantity, line.maxStock, MAX_LINE_QUANTITY));
  commit();
}

export function removeFromCart(sku) {
  lines = lines.filter((l) => l.sku !== sku);
  commit();
}

export function clearCart() {
  lines = [];
  commit();
}

export function onCartChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
