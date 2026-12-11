import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createPart, calculateMargin, isBelowMinimum, fitsVehicle, statusesOf, toPartView, toPublicPartView } from '../src/domain/part.js';
import { needsRestock, reorderQuantity } from '../src/domain/requisition.js';
import { createComplaint, transition } from '../src/domain/complaint.js';
import { validateOrderInput } from '../src/domain/order.js';
import { ValidationError, ConflictError } from '../src/domain/errors.js';

const base = {
  sku: 'ac-test-1', oem: '123', name: 'Pastillas', category: 'Frenos', brand: 'Toyota',
  models: ['Corolla'], yearFrom: 2014, yearTo: 2019, condition: 'Nuevo', origin: 'Japón',
  stock: 3, inTransit: 0, sold: 0, minStock: 6, cost: 20, price: 50, supplier: 'Akebono',
};

describe('Pieza', () => {
  test('normaliza el SKU a mayúsculas', () => {
    assert.equal(createPart(base).sku, 'AC-TEST-1');
  });

  test('rechaza categoría, condición y precio menor que el costo', () => {
    assert.throws(() => createPart({ ...base, category: 'Juguetes' }), ValidationError);
    assert.throws(() => createPart({ ...base, condition: 'Roto' }), ValidationError);
    assert.throws(() => createPart({ ...base, price: 10 }), ValidationError);
    assert.throws(() => createPart({ ...base, stock: -1 }), ValidationError);
  });

  test('calcula margen y detecta stock bajo mínimo', () => {
    const p = createPart(base);
    assert.equal(calculateMargin(p), 60);
    assert.equal(isBelowMinimum(p), true);
  });

  test('una referencia puede estar en varios estados a la vez', () => {
    assert.deepEqual(statusesOf({ stock: 2, inTransit: 5, sold: 1 }), ['almacen', 'transito', 'vendido']);
    assert.deepEqual(statusesOf({ stock: 0, inTransit: 0, sold: 0 }), []);
  });

  test('la vista pública quita "vendido" de statuses; la de administrador lo conserva', () => {
    const part = createPart({ ...base, stock: 2, inTransit: 1, sold: 4 });
    assert.deepEqual(toPublicPartView(part).statuses, ['almacen', 'transito']);
    assert.deepEqual(toPartView(part).statuses, ['almacen', 'transito', 'vendido']);
    assert.deepEqual(toPublicPartView(createPart({ ...base, stock: 0, sold: 4 })).statuses, []);
    assert.equal('sold' in toPublicPartView(part), false);
  });
  test('compatibilidad por marca, modelo y año', () => {
    const p = createPart(base);
    assert.equal(fitsVehicle(p, { brand: 'Toyota', model: 'Corolla', year: 2016 }), true);
    assert.equal(fitsVehicle(p, { brand: 'Toyota', model: 'Corolla', year: 2021 }), false);
    assert.equal(fitsVehicle(p, { brand: 'Toyota', model: 'Hilux' }), false);
    assert.equal(fitsVehicle(p, { brand: 'BMW' }), false);
    assert.equal(fitsVehicle({ ...p, brand: 'Universal' }, { brand: 'BMW' }), true);
  });
});

describe('Requisa', () => {
  test('pide hasta el doble del mínimo descontando lo que viene en camino', () => {
    assert.equal(reorderQuantity({ stock: 3, inTransit: 0, minStock: 6 }), 9);
    assert.equal(reorderQuantity({ stock: 1, inTransit: 2, minStock: 4 }), 5);
  });

  test('no pide si la importación en camino cubre el mínimo', () => {
    assert.equal(needsRestock({ stock: 0, inTransit: 40, minStock: 10 }), false);
    assert.equal(needsRestock({ stock: 0, inTransit: 0, minStock: 4 }), true);
  });
});

describe('Quejas', () => {
  test('nace abierta y exige pedido y detalle', () => {
    assert.equal(createComplaint({ orderId: 'pd-1', detail: 'Llegó roto' }).status, 'Abierta');
    assert.throws(() => createComplaint({ orderId: '', detail: 'x' }), ValidationError);
  });

  test('respeta las transiciones de estado', () => {
    const c = { status: 'Abierta' };
    assert.equal(transition(c, 'En proceso').status, 'En proceso');
    assert.throws(() => transition({ status: 'Resuelta' }, 'En proceso'), ConflictError);
    assert.throws(() => transition(c, 'Archivada'), ValidationError);
  });
});

describe('Pedido', () => {
  test('rechaza pedidos vacíos, cantidades inválidas y piezas repetidas', () => {
    assert.throws(() => validateOrderInput({ lines: [] }), ValidationError);
    assert.throws(() => validateOrderInput({ lines: [{ sku: 'A', quantity: 0 }] }), ValidationError);
    assert.throws(() => validateOrderInput({ lines: [{ sku: 'A', quantity: 1 }, { sku: 'a', quantity: 2 }] }), ValidationError);
  });
});
