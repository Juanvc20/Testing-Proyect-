import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { createServices } from '../src/app.js';
import { ConflictError, NotFoundError, ValidationError } from '../src/domain/errors.js';
import { seed, ORDER_CONTACT } from './testKit.js';

const ADMIN = 'admin@prueba.test';
const SKU = 'AC-BRK-0142'; // stock 24, mínimo 6, vendidas 31
const newPart = {
  sku: 'ac-new-1', oem: '99', name: 'Pieza nueva', category: 'Motor', brand: 'Toyota', models: ['Corolla'],
  condition: 'Nuevo', origin: 'Japón', stock: 7, inTransit: 0, minStock: 2, cost: 10, price: 20, supplier: 'Denso',
};
let services;
let store;
let events;

beforeEach(() => {
  store = new JsonStore({ initialData: seed });
  services = createServices(store);
  events = [];
  services.events.subscribe((event) => events.push(event));
});

const eventsOf = (type) => events.filter((e) => e.type === type).map((e) => e.payload);
const movementsOf = (sku) => services.stock.listMovements({ sku });

describe('Stock: entradas, salidas y ajustes', () => {
  test('una entrada suma, anota el movimiento y emite stock.changed', async () => {
    const { part, movement } = await services.stock.adjustStock(SKU, { delta: 6, reason: 'entrada', note: 'Compra' }, ADMIN);
    assert.equal(part.stock, 30);
    assert.match(movement.id, /^MV-\d{4}$/);
    assert.deepEqual(
      { sku: movement.sku, delta: movement.delta, stockAfter: movement.stockAfter, reason: movement.reason, note: movement.note, actor: movement.actor },
      { sku: SKU, delta: 6, stockAfter: 30, reason: 'entrada', note: 'Compra', actor: ADMIN },
    );
    assert.ok(!Number.isNaN(Date.parse(movement.at)));
    const [event] = eventsOf('stock.changed');
    assert.deepEqual(event, { sku: SKU, stock: 30, inTransit: 0, belowMinimum: false, delta: 6, reason: 'entrada', at: movement.at });
    assert.equal(part.sold, 31, 'solo la venta incrementa sold');
  });

  test('una salida resta y un ajuste puede ir en cualquier sentido', async () => {
    await services.stock.adjustStock(SKU, { delta: -4, reason: 'salida' }, ADMIN);
    const { part } = await services.stock.adjustStock(SKU, { delta: -1, reason: 'ajuste' }, ADMIN);
    assert.equal(part.stock, 19);
    assert.deepEqual(movementsOf(SKU).map((m) => m.reason), ['ajuste', 'salida']);
  });

  test('rechaza dejar el stock negativo y no registra nada ni emite evento', async () => {
    await assert.rejects(services.stock.adjustStock(SKU, { delta: -25, reason: 'salida' }, ADMIN), ConflictError);
    assert.equal(services.catalog.getPart(SKU).stock, 24);
    assert.equal(movementsOf(SKU).length, 0);
    assert.equal(events.length, 0);
  });

  test('rechaza datos inválidos y SKU inexistente', async () => {
    await assert.rejects(services.stock.adjustStock(SKU, { delta: 0, reason: 'ajuste' }, ADMIN), ValidationError);
    await assert.rejects(services.stock.adjustStock('NO-EXISTE', { delta: 1, reason: 'entrada' }, ADMIN), NotFoundError);
    assert.equal(events.length, 0);
  });

  test('marca belowMinimum cuando el stock cae bajo el mínimo', async () => {
    await services.stock.adjustStock(SKU, { delta: -19, reason: 'salida' }, ADMIN);
    assert.equal(eventsOf('stock.changed').at(-1).belowMinimum, true);
  });

  test('dos salidas simultáneas no pueden dejar el stock negativo', async () => {
    const results = await Promise.allSettled([
      services.stock.adjustStock(SKU, { delta: -20, reason: 'salida' }, ADMIN),
      services.stock.adjustStock(SKU, { delta: -20, reason: 'salida' }, ADMIN),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(services.catalog.getPart(SKU).stock, 4);
    assert.equal(movementsOf(SKU).length, 1);
  });
});

describe('Stock: todo camino deja movimiento y evento', () => {
  test('el alta con stock inicial registra "alta"; sin stock no registra nada', async () => {
    await services.inventory.addPart(newPart, ADMIN);
    const [alta] = movementsOf('AC-NEW-1');
    assert.deepEqual({ delta: alta.delta, stockAfter: alta.stockAfter, reason: alta.reason, actor: alta.actor }, { delta: 7, stockAfter: 7, reason: 'alta', actor: ADMIN });
    assert.equal(eventsOf('stock.changed').length, 1);
    assert.deepEqual(eventsOf('catalog.changed').map((e) => [e.reason, e.sku]), [['created', 'AC-NEW-1']]);

    await services.inventory.addPart({ ...newPart, sku: 'ac-new-2', stock: 0 }, ADMIN);
    assert.equal(movementsOf('AC-NEW-2').length, 0);
  });

  test('un alta duplicada no deja movimientos ni eventos', async () => {
    await assert.rejects(services.inventory.addPart({ ...newPart, sku: SKU }, ADMIN), ConflictError);
    assert.equal(services.stock.listMovements({}).length, 0);
    assert.equal(events.length, 0);
  });

  test('editar el stock con PUT registra "ajuste" con la diferencia', async () => {
    const part = await services.inventory.updatePart(SKU, { stock: 20 }, ADMIN);
    assert.equal(part.stock, 20);
    const [ajuste] = movementsOf(SKU);
    assert.deepEqual({ delta: ajuste.delta, stockAfter: ajuste.stockAfter, reason: ajuste.reason }, { delta: -4, stockAfter: 20, reason: 'ajuste' });
    assert.equal(eventsOf('stock.changed').length, 1);
    assert.equal(eventsOf('catalog.changed').length, 0, 'solo cambió el stock');
  });

  test('un PUT con otros datos emite catalog.changed y no toca el stock; sold no se reescribe', async () => {
    const part = await services.inventory.updatePart(SKU, { name: 'Pastillas renovadas', sold: 999 }, ADMIN);
    assert.equal(part.sold, 31);
    assert.equal(movementsOf(SKU).length, 0);
    assert.equal(eventsOf('stock.changed').length, 0);
    assert.deepEqual(eventsOf('catalog.changed').map((e) => e.reason), ['updated']);
  });

  test('un PUT que cambia el precio emite price.changed', async () => {
    await services.inventory.updatePart(SKU, { price: 50 }, ADMIN);
    assert.deepEqual(eventsOf('price.changed').map((e) => [e.price, e.previousPrice]), [[50, 42]]);
  });

  test('un PUT inválido no deja nada a medias', async () => {
    await assert.rejects(services.inventory.updatePart(SKU, { stock: 5, price: 1 }, ADMIN), ValidationError);
    assert.equal(services.catalog.getPart(SKU).stock, 24);
    assert.equal(movementsOf(SKU).length, 0);
    assert.equal(events.length, 0);
  });

  test('la baja con stock registra "baja" por todo el stock; sin stock no registra', async () => {
    await services.inventory.removePart(SKU, ADMIN);
    const [baja] = movementsOf(SKU);
    assert.deepEqual({ delta: baja.delta, stockAfter: baja.stockAfter, reason: baja.reason, actor: baja.actor }, { delta: -24, stockAfter: 0, reason: 'baja', actor: ADMIN });
    assert.equal(eventsOf('stock.changed')[0].stock, 0);
    assert.deepEqual(eventsOf('catalog.changed').map((e) => e.reason), ['removed']);
    assert.throws(() => services.catalog.getPart(SKU), NotFoundError);

    await services.inventory.addPart({ ...newPart, stock: 0 }, ADMIN);
    await services.inventory.removePart('AC-NEW-1', ADMIN);
    assert.equal(movementsOf('AC-NEW-1').length, 0);
  });

  test('la venta anota un movimiento "venta" por línea con el id del pedido y actor cliente', async () => {
    const order = await services.orders.placeOrder({ ...ORDER_CONTACT, lines: [{ sku: SKU, quantity: 2 }, { sku: 'AC-BRK-0177', quantity: 1 }] });
    const [first] = movementsOf(SKU);
    assert.deepEqual(
      { delta: first.delta, stockAfter: first.stockAfter, reason: first.reason, note: first.note, actor: first.actor },
      { delta: -2, stockAfter: 22, reason: 'venta', note: order.id, actor: 'cliente' },
    );
    assert.equal(movementsOf('AC-BRK-0177').length, 1);
    assert.deepEqual(eventsOf('stock.changed').map((e) => [e.sku, e.stock, e.reason]), [[SKU, 22, 'venta'], ['AC-BRK-0177', 7, 'venta']]);
    assert.equal(services.catalog.getPart(SKU, { admin: true }).sold, 33);
  });

  test('una venta multilínea fallida no deja movimientos, pedido ni eventos', async () => {
    await assert.rejects(
      services.orders.placeOrder({ ...ORDER_CONTACT, lines: [{ sku: SKU, quantity: 1 }, { sku: 'AC-ENG-0144', quantity: 5 }] }),
      ConflictError,
    );
    assert.equal(services.stock.listMovements({}).length, 0);
    assert.equal(events.length, 0);
    assert.equal(services.orders.list().length, seed.orders.length);
  });

  test('si falla el registro del movimiento, la pieza vuelve a su stock anterior', async () => {
    const broken = createServices(new JsonStore({ initialData: seed }));
    broken.stock.ledger.movements.create = async () => { throw new Error('disco lleno'); };
    await assert.rejects(broken.stock.adjustStock(SKU, { delta: 1, reason: 'entrada' }, ADMIN), /disco lleno/);
    assert.equal(broken.catalog.getPart(SKU).stock, 24);
  });
});

describe('Precio', () => {
  test('cambia el precio, emite price.changed sin costo ni margen y no toca el stock', async () => {
    const part = await services.stock.changePrice(SKU, 55.5);
    assert.equal(part.price, 55.5);
    assert.equal(part.stock, 24);
    const [event] = eventsOf('price.changed');
    assert.deepEqual(Object.keys(event).sort(), ['at', 'previousPrice', 'price', 'sku']);
    assert.deepEqual([event.price, event.previousPrice], [55.5, 42]);
  });

  test('rechaza un precio menor al costo sin emitir nada', async () => {
    await assert.rejects(services.stock.changePrice(SKU, 18), ValidationError);
    await assert.rejects(services.stock.changePrice('NO-EXISTE', 30), NotFoundError);
    assert.equal(services.catalog.getPart(SKU).price, 42);
    assert.equal(events.length, 0);
  });

  test('un precio igual al actual no emite evento', async () => {
    await services.stock.changePrice(SKU, 42);
    assert.equal(events.length, 0);
  });
});

describe('Historial de movimientos', () => {
  test('lista del más reciente al más antiguo, filtra por sku y motivo, y aplica límite', async () => {
    await services.stock.adjustStock(SKU, { delta: 1, reason: 'entrada' }, ADMIN);
    await services.stock.adjustStock(SKU, { delta: -1, reason: 'salida' }, ADMIN);
    await services.stock.adjustStock('AC-BRK-0177', { delta: 2, reason: 'entrada' }, ADMIN);

    assert.deepEqual(services.stock.listMovements({}).map((m) => m.id), ['MV-0003', 'MV-0002', 'MV-0001']);
    assert.deepEqual(services.stock.listMovements({ sku: 'ac-brk-0142' }).map((m) => m.reason), ['salida', 'entrada']);
    assert.deepEqual(services.stock.listMovements({ reason: 'entrada' }).map((m) => m.id), ['MV-0003', 'MV-0001']);
    assert.equal(services.stock.listMovements({ limit: '1' }).length, 1);
  });
});

describe('Vista pública, expectedStock y pedidos mal formados', () => {
  test('la vista pública del servicio oculta los campos internos y el orden interno se rechaza', () => {
    const publicPart = services.catalog.getPart(SKU);
    for (const field of ['cost', 'margin', 'supplier', 'location', 'minStock', 'sold', 'stockValue']) {
      assert.equal(field in publicPart, false, field);
    }
    assert.equal(publicPart.belowMinimum, false);
    assert.throws(() => services.catalog.search({ sort: 'cost' }), ValidationError);
    assert.throws(() => services.catalog.search({ status: 'vendido' }), ValidationError);
    assert.equal(services.catalog.search({ sort: 'cost' }, { admin: true }).total > 0, true);
  });

  test('expectedStock distinto del actual rechaza la edición con ConflictError y no escribe', async () => {
    await services.stock.adjustStock(SKU, { delta: -1, reason: 'salida' }, ADMIN);
    await assert.rejects(services.inventory.updatePart(SKU, { name: 'X', expectedStock: 24 }, ADMIN), ConflictError);
    assert.equal(services.catalog.getPart(SKU).name === 'X', false);
    await services.inventory.updatePart(SKU, { name: 'Y', expectedStock: 23 }, ADMIN);
    assert.equal(services.catalog.getPart(SKU).name, 'Y');
    assert.equal(movementsOf(SKU).length, 1, 'la edición sin cambio de stock no suma movimientos');
  });

  test('un pedido con líneas nulas o de tipo incorrecto lanza ValidationError', async () => {
    for (const lines of [[null], [7], [{ sku: {}, quantity: 1 }]]) {
      await assert.rejects(services.orders.placeOrder({ ...ORDER_CONTACT, lines }), ValidationError);
    }
  });
});