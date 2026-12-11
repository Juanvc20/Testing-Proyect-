import { ValidationError } from './errors.js';

/** Valida las líneas que llegan del carrito: [{ sku, quantity }]. */
export function validateOrderInput(input) {
  const lines = Array.isArray(input?.lines) ? input.lines : [];
  const errors = [];
  if (!lines.length) errors.push('el pedido no tiene líneas');
  lines.forEach((l, i) => {
    if (typeof l?.sku !== 'string' || !l.sku.trim()) errors.push(`línea ${i + 1}: falta sku (texto)`);
    if (!Number.isInteger(l?.quantity) || l.quantity < 1) errors.push(`línea ${i + 1}: quantity debe ser un entero ≥ 1`);
  });
  if (errors.length) throw new ValidationError('El pedido tiene datos inválidos', errors);
  const skus = lines.map((l) => l.sku.toUpperCase());
  if (new Set(skus).size !== skus.length) errors.push('hay piezas repetidas en el pedido');
  if (errors.length) throw new ValidationError('El pedido tiene datos inválidos', errors);
  return {
    customer: String(input.customer ?? '').trim() || 'Cliente de mostrador',
    lines: lines.map((l) => ({ sku: String(l.sku).toUpperCase(), quantity: l.quantity })),
  };
}

export const orderTotal = (lines) =>
  Math.round(lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0) * 100) / 100;
