import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { createServices } from '../src/app.js';
import { ConflictError, NotFoundError } from '../src/domain/errors.js';
import { ORDER_CONTACT } from './testKit.js';

const seed = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8'));
const clock = () => new Date(2026, 10, 30, 18, 0); // hora local
let services;

beforeEach(() => {
  services = createServices(new JsonStore({ initialData: seed }), { clock });
});

describe('Catálogo', () => {
  test('filtra por vehículo e incluye piezas universales', () => {
    const { items } = services.catalog.search({ brand: 'Toyota', model: 'Corolla', year: '2016' });
    const skus = items.map((p) => p.sku);
    assert.ok(skus.includes('AC-BRK-0142'));
    assert.ok(skus.includes('AC-ELE-0042'), 'la batería universal debe aparecer');
    assert.ok(!skus.includes('AC-SUS-0066'), 'el amortiguador de Hilux no sirve para Corolla');
  });

  test('filtra por categoría y rango de precio, y ordena', () => {
    const { items } = services.catalog.search({ category: 'Frenos', maxPrice: '50', sort: 'price', dir: 'desc' });
    assert.deepEqual(items.map((p) => p.price), [49, 42]);
  });

  test('arma el árbol de vehículos sin la marca Universal', () => {
    const vehicles = services.catalog.vehicles();
    assert.ok(!vehicles.some((v) => v.brand === 'Universal'));
    const corolla = vehicles.find((v) => v.brand === 'Toyota').models.find((m) => m.name === 'Corolla');
    assert.equal(corolla.years[0], 2019);
    assert.equal(corolla.years.at(-1), 2014);
  });
});

describe('Ventas', () => {
  test('descuenta stock, suma vendidas y registra el pedido con total', async () => {
    const order = await services.orders.placeOrder({ ...ORDER_CONTACT, lines: [{ sku: 'AC-BRK-0142', quantity: 2 }] });
    assert.equal(order.total, 84);
    assert.match(order.id, /^PD-\d+$/);
    const part = services.catalog.getPart('AC-BRK-0142', { admin: true });
    assert.equal(part.stock, 22);
    assert.equal(part.sold, 33);
  });

  test('rechaza la venta sin stock y no toca nada (todo o nada)', async () => {
    await assert.rejects(
      services.orders.placeOrder({ ...ORDER_CONTACT, lines: [{ sku: 'AC-BRK-0142', quantity: 1 }, { sku: 'AC-ENG-0144', quantity: 5 }] }),
      ConflictError,
    );
    assert.equal(services.catalog.getPart('AC-BRK-0142').stock, 24);
  });

  test('una venta que deja la pieza bajo mínimo la manda a la requisa', async () => {
    const before = services.requisition.today().lines.some((l) => l.partSku === 'AC-SUS-0066');
    assert.equal(before, false);
    await services.orders.placeOrder({ ...ORDER_CONTACT, lines: [{ sku: 'AC-SUS-0066', quantity: 6 }] });
    const line = services.requisition.today().lines.find((l) => l.partSku === 'AC-SUS-0066');
    assert.equal(line.quantity, 10); // mínimo 8 → objetivo 16, quedan 6
  });
});

describe('Requisa y quejas', () => {
  test('la requisa calcula totales y deja fuera lo que ya viene en camino', () => {
    const rq = services.requisition.today();
    assert.equal(rq.code, 'RQ-20261130');
    assert.ok(!rq.lines.some((l) => l.partSku === 'AC-ENG-0120'), 'las bujías en tránsito cubren el mínimo');
    const expected = rq.lines.reduce((s, l) => s + l.quantity * l.unitCost, 0);
    assert.equal(rq.totals.purchaseTotal, Math.round(expected * 100) / 100);
  });

  test('marcar un pedido de cliente como pedido lo saca de la requisa', async () => {
    await services.requisition.updateRequestStatus('SC-0001', 'Pedida');
    assert.ok(!services.requisition.today().lines.some((l) => l.requestId === 'SC-0001'));
  });

  test('una queja toma el monto del pedido y exige que el pedido exista', async () => {
    const c = await services.complaints.open({ orderId: 'PD-20871', detail: 'Falta un tornillo' });
    assert.equal(c.orderAmount, 238);
    assert.equal(c.id, 'QJ-0486');
    await assert.rejects(services.complaints.open({ orderId: 'PD-1', detail: 'x' }), NotFoundError);
  });
});
