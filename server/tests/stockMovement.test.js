import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateStockChange, nextStockLevel, createMovement, normalizeMovementQuery,
  MAX_NOTE_LENGTH, DEFAULT_MOVEMENTS_LIMIT, MAX_MOVEMENTS_LIMIT,
} from '../src/domain/stockMovement.js';
import { changePrice, describePartChanges, createPart } from '../src/domain/part.js';
import { stockChangedPayload } from '../src/domain/liveEvents.js';
import { ValidationError, ConflictError } from '../src/domain/errors.js';

const part = createPart({
  sku: 'ac-mov-1', oem: '1', name: 'Filtro', category: 'Motor', brand: 'Toyota', models: ['Corolla'],
  condition: 'Nuevo', origin: 'Japón', stock: 4, inTransit: 2, sold: 0, minStock: 6, cost: 10, price: 25, supplier: 'Denso',
});

describe('Movimiento de stock: validación', () => {
  test('acepta entrada, salida y ajuste con su signo correcto', () => {
    assert.deepEqual(validateStockChange({ delta: 5, reason: 'entrada' }), { delta: 5, reason: 'entrada', note: '' });
    assert.equal(validateStockChange({ delta: -2, reason: 'salida', note: '  merma  ' }).note, 'merma');
    assert.equal(validateStockChange({ delta: -1, reason: 'ajuste' }).reason, 'ajuste');
    assert.equal(validateStockChange({ delta: 1, reason: 'ajuste' }).delta, 1);
  });

  test('rechaza delta 0, decimal o texto, y motivos incoherentes con el signo', () => {
    assert.throws(() => validateStockChange({ delta: 0, reason: 'ajuste' }), ValidationError);
    assert.throws(() => validateStockChange({ delta: 1.5, reason: 'entrada' }), ValidationError);
    assert.throws(() => validateStockChange({ delta: '3', reason: 'entrada' }), ValidationError);
    assert.throws(() => validateStockChange({ delta: -3, reason: 'entrada' }), ValidationError);
    assert.throws(() => validateStockChange({ delta: 3, reason: 'salida' }), ValidationError);
    assert.throws(() => validateStockChange({ delta: 3, reason: 'venta' }), ValidationError);
    assert.throws(() => validateStockChange(undefined), ValidationError);
  });

  test('limita la nota a 200 caracteres', () => {
    assert.equal(validateStockChange({ delta: 1, reason: 'entrada', note: 'x'.repeat(MAX_NOTE_LENGTH) }).note.length, MAX_NOTE_LENGTH);
    assert.throws(() => validateStockChange({ delta: 1, reason: 'entrada', note: 'x'.repeat(MAX_NOTE_LENGTH + 1) }), ValidationError);
    assert.throws(() => validateStockChange({ delta: 1, reason: 'entrada', note: 42 }), ValidationError);
  });
});

describe('Movimiento de stock: reglas', () => {
  test('el stock nunca puede quedar negativo', () => {
    assert.equal(nextStockLevel(4, -4), 0);
    assert.equal(nextStockLevel(4, 3), 7);
    assert.throws(() => nextStockLevel(4, -5), ConflictError);
  });

  test('un movimiento exige motivo conocido y autor', () => {
    const base = { sku: 'A', delta: 1, stockAfter: 1, at: '2026-01-01T00:00:00.000Z' };
    assert.equal(createMovement({ ...base, reason: 'alta', actor: 'a@b.test' }).note, '');
    assert.throws(() => createMovement({ ...base, reason: 'robo', actor: 'a@b.test' }), ValidationError);
    assert.throws(() => createMovement({ ...base, reason: 'alta', actor: '' }), ValidationError);
  });

  test('normaliza los filtros del historial: límite por defecto, tope y valores inválidos', () => {
    assert.deepEqual(normalizeMovementQuery({}), { sku: null, reason: null, limit: DEFAULT_MOVEMENTS_LIMIT });
    assert.equal(normalizeMovementQuery({ sku: ' ac-1 ' }).sku, 'AC-1');
    assert.equal(normalizeMovementQuery({ limit: '9999' }).limit, MAX_MOVEMENTS_LIMIT);
    assert.throws(() => normalizeMovementQuery({ limit: '0' }), ValidationError);
    assert.throws(() => normalizeMovementQuery({ limit: 'abc' }), ValidationError);
    assert.throws(() => normalizeMovementQuery({ reason: 'robo' }), ValidationError);
  });
});

describe('Cambio de precio', () => {
  test('acepta un precio igual o mayor al costo y no muta la pieza', () => {
    assert.equal(changePrice(part, 10).price, 10);
    assert.equal(changePrice(part, 30.456).price, 30.46);
    assert.equal(part.price, 25);
  });

  test('rechaza precios menores al costo, no finitos o que no son número', () => {
    assert.throws(() => changePrice(part, 9.99), ValidationError);
    assert.throws(() => changePrice(part, Number.NaN), ValidationError);
    assert.throws(() => changePrice(part, Infinity), ValidationError);
    assert.throws(() => changePrice(part, '30'), ValidationError);
    assert.throws(() => changePrice(part, undefined), ValidationError);
  });
});

describe('Cambios de una pieza y eventos', () => {
  test('distingue cambios de stock, de precio y de otros datos', () => {
    assert.deepEqual(describePartChanges(part, { ...part, stock: 9 }), {
      stockDelta: 5, priceChanged: false, previousPrice: 25, otherDataChanged: false,
    });
    assert.equal(describePartChanges(part, { ...part, price: 30 }).priceChanged, true);
    assert.equal(describePartChanges(part, { ...part, name: 'Otro' }).otherDataChanged, true);
    assert.equal(describePartChanges(part, { ...part, models: ['Corolla', 'Yaris'] }).otherDataChanged, true);
    assert.equal(describePartChanges(part, { ...part, stock: 1, price: 40 }).otherDataChanged, false);
  });

  test('la carga de stock.changed nunca incluye costo ni margen', () => {
    const payload = stockChangedPayload(part, { delta: -1, reason: 'venta', at: '2026-01-01T00:00:00.000Z' });
    assert.deepEqual(Object.keys(payload).sort(), ['at', 'belowMinimum', 'delta', 'inTransit', 'reason', 'sku', 'stock']);
    assert.equal(payload.belowMinimum, true);
  });
});
