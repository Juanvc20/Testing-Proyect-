import { test, describe, beforeEach, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { PostgresStore } from '../src/repositories/postgresStore.js';
import { createServices } from '../src/app.js';
import { ConflictError, NotFoundError, ValidationError, TooManyRequestsError } from '../src/domain/errors.js';
import {
  validateOrderInput, normalizeOrder, assertTransition, validatePayment, validateManualStatus,
  parseOrderFilters, matchesOrderFilters, MAX_ORDER_LINES, MAX_LINE_QUANTITY, ORDER_STATUSES,
} from '../src/domain/order.js';
import { OrderRateLimiter } from '../src/services/orderRateLimiter.js';
import {
  seed, ORDER_CONTACT, createTestAdmin, startTestServer, createClient, openEventStream, registerCustomer,
} from './testKit.js';

const ADMIN = 'admin@prueba.test';
const SKU = 'AC-BRK-0142'; // stock 24, vendidas 31
const SKU_2 = 'AC-BRK-0177';
const LINES = [{ sku: SKU, quantity: 2 }];
const LEGACY_ID = 'PD-20871';
const MS_PER_HOUR = 3_600_000;

const invalid = (input) => assert.throws(() => validateOrderInput(input), ValidationError);

describe('Dominio: validación del pedido', () => {
  test('acepta recogida sin dirección y normaliza los datos', () => {
    const order = validateOrderInput({ ...ORDER_CONTACT, phone: ' +1 (809) 555-0100 ', address: 'ignorada', notes: ' tocar timbre ', lines: [{ sku: 'ac-brk-0142', quantity: 1 }] });
    assert.deepEqual(order, {
      customer: 'Cliente de prueba', phone: '+1 (809) 555-0100', delivery: 'recogida', address: '', notes: 'tocar timbre',
      lines: [{ sku: SKU, quantity: 1 }],
    });
  });

  test('el nombre es opcional y por defecto es "Cliente de mostrador"', () => {
    assert.equal(validateOrderInput({ phone: '8095550100', delivery: 'recogida', lines: LINES }).customer, 'Cliente de mostrador');
  });

  test('el teléfono es obligatorio: 7 a 20 caracteres, solo dígitos, espacios, +, - y paréntesis', () => {
    const base = { delivery: 'recogida', lines: LINES };
    for (const phone of [undefined, '', '   ', 123456789, '123456', '1'.repeat(21), '809-555-01xx', '809.555.0100', 'abcdefgh']) {
      invalid({ ...base, phone });
    }
    for (const phone of ['1234567', '1'.repeat(20), '+1 (809) 555-0100']) {
      assert.equal(validateOrderInput({ ...base, phone }).phone, phone);
    }
  });

  test('la entrega es obligatoria y la dirección solo cuando es envío (≤ 200)', () => {
    const base = { phone: '8095550100', lines: LINES };
    invalid({ ...base });
    invalid({ ...base, delivery: 'domicilio' });
    invalid({ ...base, delivery: 'envio' });
    invalid({ ...base, delivery: 'envio', address: '   ' });
    invalid({ ...base, delivery: 'envio', address: 'x'.repeat(201) });
    invalid({ ...base, delivery: 'envio', address: 42 });
    assert.equal(validateOrderInput({ ...base, delivery: 'envio', address: 'x'.repeat(200) }).address.length, 200);
  });

  test('notas ≤ 300 y de tipo texto; nombre ≤ 100', () => {
    const base = { ...ORDER_CONTACT, lines: LINES };
    invalid({ ...base, notes: 'x'.repeat(301) });
    invalid({ ...base, notes: 5 });
    invalid({ ...base, customer: 'x'.repeat(101) });
    assert.equal(validateOrderInput({ ...base, notes: 'x'.repeat(300) }).notes.length, 300);
  });

  test('topes: 30 líneas por pedido y cantidad por línea ≤ 50', () => {
    const many = Array.from({ length: MAX_ORDER_LINES + 1 }, (_, i) => ({ sku: `SKU-${i}`, quantity: 1 }));
    invalid({ ...ORDER_CONTACT, lines: many });
    invalid({ ...ORDER_CONTACT, lines: [{ sku: SKU, quantity: MAX_LINE_QUANTITY + 1 }] });
    assert.equal(validateOrderInput({ ...ORDER_CONTACT, lines: [{ sku: SKU, quantity: MAX_LINE_QUANTITY }] }).lines[0].quantity, MAX_LINE_QUANTITY);
    assert.equal(validateOrderInput({ ...ORDER_CONTACT, lines: many.slice(0, MAX_ORDER_LINES) }).lines.length, MAX_ORDER_LINES);
  });

  test('sigue rechazando líneas vacías, mal formadas o repetidas', () => {
    invalid({ ...ORDER_CONTACT, lines: [] });
    invalid({ ...ORDER_CONTACT });
    invalid({ ...ORDER_CONTACT, lines: [null] });
    invalid({ ...ORDER_CONTACT, lines: [{ sku: SKU, quantity: 1.5 }] });
    invalid({ ...ORDER_CONTACT, lines: [{ sku: SKU, quantity: 1 }, { sku: SKU.toLowerCase(), quantity: 1 }] });
    invalid(null);
  });
});

describe('Dominio: estados y transiciones', () => {
  const order = (status) => ({ id: 'PD-1', status });
  const ALLOWED = [['pendiente', 'pagado'], ['pendiente', 'cancelado'], ['pagado', 'enviado'], ['pagado', 'cancelado'], ['enviado', 'entregado']];

  test('solo las cinco transiciones permitidas pasan; las demás son 409', () => {
    const statuses = Object.values(ORDER_STATUSES);
    for (const from of statuses) {
      for (const to of statuses) {
        const allowed = ALLOWED.some(([a, b]) => a === from && b === to);
        if (allowed) assert.doesNotThrow(() => assertTransition(order(from), to), `${from}→${to}`);
        else assert.throws(() => assertTransition(order(from), to), ConflictError, `${from}→${to}`);
      }
    }
  });

  test('los estados finales lo dicen en el mensaje', () => {
    assert.throws(() => assertTransition(order('entregado'), 'cancelado'), /estado final/);
    assert.throws(() => assertTransition(order('cancelado'), 'pagado'), /estado final/);
  });

  test('pago: método permitido y referencia opcional ≤ 60', () => {
    assert.deepEqual(validatePayment({ method: 'efectivo' }), { method: 'efectivo', reference: '' });
    assert.deepEqual(validatePayment({ method: 'transferencia', reference: ' 123 ' }), { method: 'transferencia', reference: '123' });
    for (const input of [null, {}, { method: 'cheque' }, { method: 'otro', reference: 'x'.repeat(61) }, { method: 'otro', reference: 7 }]) {
      assert.throws(() => validatePayment(input), ValidationError);
    }
  });

  test('PATCH acepta enviado, entregado y cancelado; "pagado" remite al pago', () => {
    for (const status of ['enviado', 'entregado', 'cancelado']) assert.equal(validateManualStatus(status), status);
    assert.throws(() => validateManualStatus('pagado'), /payment/);
    assert.throws(() => validateManualStatus('pendiente'), ValidationError);
    assert.throws(() => validateManualStatus(undefined), ValidationError);
  });

  test('filtros: estado válido y búsqueda por id, cliente o teléfono', () => {
    assert.throws(() => parseOrderFilters({ status: 'roto' }), ValidationError);
    const o = normalizeOrder({ id: 'PD-0007', customer: 'Taller Ruiz', phone: '+1 (809) 555-0100', status: 'pendiente' });
    const match = (query) => matchesOrderFilters(o, parseOrderFilters(query));
    assert.equal(match({ q: 'pd-0007' }), true);
    assert.equal(match({ q: 'ruiz' }), true);
    assert.equal(match({ q: '5550100' }), true);
    assert.equal(match({ q: '809 555' }), true);
    assert.equal(match({ q: 'pd-9999' }), false);
    assert.equal(match({ status: 'pagado' }), false);
    assert.equal(match({ status: 'pendiente', q: 'ruiz' }), true);
  });
});

describe('Dominio: pedidos anteriores a la Etapa 4', () => {
  test('sin estado se leen como entregado, con contacto vacío, y no se modifica el original', () => {
    const legacy = seed.orders.find((o) => o.id === LEGACY_ID);
    const normalized = normalizeOrder(legacy);
    assert.deepEqual(
      { status: normalized.status, phone: normalized.phone, delivery: normalized.delivery, address: normalized.address, notes: normalized.notes, payment: normalized.payment, history: normalized.history },
      { status: 'entregado', phone: '', delivery: '', address: '', notes: '', payment: null, history: [] },
    );
    assert.equal(normalized.total, legacy.total);
    assert.equal('status' in legacy, false);
  });

  test('un pedido con estado no se altera', () => {
    assert.equal(normalizeOrder({ id: 'x', status: 'pagado' }).status, 'pagado');
  });
});

describe('Límite de pedidos por cliente', () => {
  test('bloquea al agotar el cupo, informa cuánto esperar y libera al pasar la ventana', () => {
    let now = Date.UTC(2026, 11, 1);
    const limiter = new OrderRateLimiter({ maxOrders: 2, windowMs: MS_PER_HOUR, clock: () => new Date(now) });
    limiter.consume('a');
    now += 10 * 60_000;
    limiter.consume('a');
    limiter.consume('b'); // otro cliente tiene su propio cupo
    assert.throws(() => limiter.consume('a'), (error) => error instanceof TooManyRequestsError && error.retryAfterSeconds === 50 * 60);
    now += 50 * 60_000 + 1000;
    assert.doesNotThrow(() => limiter.consume('a'));
  });
});

describe('Servicio de pedidos', () => {
  let services;
  let store;
  let events;
  let now;

  beforeEach(() => {
    now = Date.UTC(2026, 11, 1, 15);
    store = new JsonStore({ initialData: seed });
    services = createServices(store, { clock: () => new Date(now) });
    events = [];
    services.events.subscribe((event) => events.push(event));
  });

  const place = (input = {}, clientId) => services.orders.placeOrder({ ...ORDER_CONTACT, lines: LINES, ...input }, clientId);
  const stockOf = (sku) => services.catalog.getPart(sku, { admin: true });
  const movements = (sku) => services.stock.listMovements({ sku });

  test('la compra nace pendiente, descuenta stock y responde solo id, estado y total', async () => {
    const receipt = await place({ delivery: 'envio', address: 'Calle 1, Santo Domingo', notes: 'Llamar antes' });
    assert.deepEqual(Object.keys(receipt).sort(), ['id', 'status', 'total']);
    assert.equal(receipt.status, 'pendiente');
    assert.equal(receipt.total, 84);
    assert.equal(stockOf(SKU).stock, 22);

    const stored = services.orders.get(receipt.id);
    assert.deepEqual(stored.history, [{ status: 'pendiente', at: new Date(now).toISOString(), actor: 'cliente' }]);
    assert.equal(stored.payment, null);
    assert.equal(stored.phone, ORDER_CONTACT.phone);
    assert.equal(stored.address, 'Calle 1, Santo Domingo');
    assert.equal(stored.notes, 'Llamar antes');
  });

  test('pedidos inválidos no tocan stock, no cuentan para el límite y no emiten eventos', async () => {
    await assert.rejects(place({ phone: '12' }), ValidationError);
    assert.equal(stockOf(SKU).stock, 24);
    assert.equal(events.length, 0);
    const limited = createServices(new JsonStore({ initialData: seed }), {});
    limited.orders.limiter = new OrderRateLimiter({ maxOrders: 1 });
    await assert.rejects(limited.orders.placeOrder({ ...ORDER_CONTACT, phone: '1', lines: LINES }, 'ip'), ValidationError);
    await limited.orders.placeOrder({ ...ORDER_CONTACT, lines: LINES }, 'ip');
    await assert.rejects(limited.orders.placeOrder({ ...ORDER_CONTACT, lines: LINES }, 'ip'), TooManyRequestsError);
  });

  test('registrar el pago: pendiente → pagado, monto = total, con historial y actor', async () => {
    const { id } = await place();
    now += 60_000;
    const paid = await services.orders.registerPayment(id, { method: 'transferencia', reference: 'TRF-889' }, ADMIN);
    assert.equal(paid.status, 'pagado');
    assert.deepEqual(paid.payment, { method: 'transferencia', reference: 'TRF-889', amount: 84, paidAt: new Date(now).toISOString(), actor: ADMIN });
    assert.deepEqual(paid.history.map((h) => [h.status, h.actor]), [['pendiente', 'cliente'], ['pagado', ADMIN]]);
  });

  test('pagar dos veces, pagar un cancelado o un método inválido fallan sin cambiar nada', async () => {
    const { id } = await place();
    await services.orders.registerPayment(id, { method: 'efectivo' }, ADMIN);
    await assert.rejects(services.orders.registerPayment(id, { method: 'efectivo' }, ADMIN), ConflictError);
    assert.equal(services.orders.get(id).history.length, 2);

    const other = await place();
    await assert.rejects(services.orders.registerPayment(other.id, { method: 'cheque' }, ADMIN), ValidationError);
    await services.orders.changeStatus(other.id, 'cancelado', ADMIN);
    await assert.rejects(services.orders.registerPayment(other.id, { method: 'efectivo' }, ADMIN), ConflictError);
    await assert.rejects(services.orders.registerPayment('PD-9999', { method: 'efectivo' }, ADMIN), NotFoundError);
  });

  test('flujo completo: pagado → enviado → entregado, y luego es final', async () => {
    const { id } = await place();
    await assert.rejects(services.orders.changeStatus(id, 'enviado', ADMIN), ConflictError, 'enviar sin pagar');
    await services.orders.registerPayment(id, { method: 'tarjeta' }, ADMIN);
    assert.equal((await services.orders.changeStatus(id, 'enviado', ADMIN)).status, 'enviado');
    await assert.rejects(services.orders.changeStatus(id, 'cancelado', ADMIN), ConflictError, 'enviado ya no se cancela');
    const delivered = await services.orders.changeStatus(id, 'entregado', ADMIN);
    assert.deepEqual(delivered.history.map((h) => h.status), ['pendiente', 'pagado', 'enviado', 'entregado']);
    await assert.rejects(services.orders.changeStatus(id, 'cancelado', ADMIN), ConflictError);
  });

  test('cancelar devuelve el stock exacto con un movimiento de entrada por línea y baja las vendidas', async () => {
    const { id } = await place({ lines: [{ sku: SKU, quantity: 3 }, { sku: SKU_2, quantity: 1 }] });
    assert.deepEqual([stockOf(SKU).stock, stockOf(SKU).sold, stockOf(SKU_2).stock], [21, 34, 7]);
    events.length = 0;

    const cancelled = await services.orders.changeStatus(id, 'cancelado', ADMIN);
    assert.equal(cancelled.status, 'cancelado');
    assert.deepEqual([stockOf(SKU).stock, stockOf(SKU).sold, stockOf(SKU_2).stock], [24, 31, 8]);

    const [back] = movements(SKU);
    assert.deepEqual(
      { delta: back.delta, stockAfter: back.stockAfter, reason: back.reason, actor: back.actor, note: back.note },
      { delta: 3, stockAfter: 24, reason: 'entrada', actor: ADMIN, note: `Cancelación del pedido ${id}` },
    );
    assert.equal(movements(SKU_2).filter((m) => m.reason === 'entrada').length, 1);
    assert.deepEqual(events.filter((e) => e.type === 'stock.changed').map((e) => [e.payload.sku, e.payload.stock]), [[SKU, 24], [SKU_2, 8]]);
    assert.deepEqual(events.filter((e) => e.type === 'order.changed').map((e) => [e.payload.reason, e.payload.status]), [['status', 'cancelado']]);
  });

  test('cancelar un pedido pagado también devuelve el stock', async () => {
    const { id } = await place();
    await services.orders.registerPayment(id, { method: 'efectivo' }, ADMIN);
    await services.orders.changeStatus(id, 'cancelado', ADMIN);
    assert.equal(stockOf(SKU).stock, 24);
    assert.equal(services.orders.get(id).payment.method, 'efectivo', 'el pago queda registrado para el reembolso manual');
  });

  test('doble cancelación: 409 y el stock no se devuelve dos veces', async () => {
    const { id } = await place();
    await services.orders.changeStatus(id, 'cancelado', ADMIN);
    await assert.rejects(services.orders.changeStatus(id, 'cancelado', ADMIN), ConflictError);
    assert.equal(stockOf(SKU).stock, 24);
    assert.equal(movements(SKU).filter((m) => m.reason === 'entrada').length, 1);
  });

  test('las vendidas nunca quedan negativas al devolver stock', async () => {
    const { id } = await place();
    await store.transaction(() => { store.collection('parts').find((p) => p.sku === SKU).sold = 0; });
    await services.orders.changeStatus(id, 'cancelado', ADMIN);
    assert.equal(stockOf(SKU).sold, 0);
  });

  test('una pieza borrada del catálogo no impide cancelar', async () => {
    const { id } = await place({ lines: [{ sku: SKU, quantity: 1 }, { sku: SKU_2, quantity: 1 }] });
    await services.inventory.removePart(SKU_2, ADMIN);
    const cancelled = await services.orders.changeStatus(id, 'cancelado', ADMIN);
    assert.equal(cancelled.status, 'cancelado');
    assert.equal(stockOf(SKU).stock, 24);
  });

  test('si falla la devolución de stock, el pedido sigue en su estado (una sola transacción)', async () => {
    const { id } = await place({ lines: [{ sku: SKU, quantity: 1 }, { sku: SKU_2, quantity: 1 }] });
    const original = services.orders.ledger.record.bind(services.orders.ledger);
    let calls = 0;
    services.orders.ledger.record = async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('disco lleno');
      return original(...args);
    };
    await assert.rejects(services.orders.changeStatus(id, 'cancelado', ADMIN), /disco lleno/);
    assert.equal(services.orders.get(id).status, 'pendiente');
    assert.deepEqual([stockOf(SKU).stock, stockOf(SKU_2).stock], [23, 7]);
  });

  test('pedido inexistente: 404; los antiguos se listan como entregados y son finales', async () => {
    assert.throws(() => services.orders.get('PD-9999'), NotFoundError);
    const legacy = services.orders.get(LEGACY_ID);
    assert.equal(legacy.status, 'entregado');
    await assert.rejects(services.orders.changeStatus(LEGACY_ID, 'cancelado', ADMIN), ConflictError);
    assert.equal(services.orders.list().length, seed.orders.length);
    assert.ok(services.orders.list().every((o) => o.status === 'entregado'));
  });

  test('list filtra por estado y búsqueda, más reciente primero', async () => {
    const first = await place({ customer: 'Ana Pérez', phone: '829 555 0199' });
    now += 1000;
    const second = await place({ customer: 'Luis Gómez' });
    await services.orders.registerPayment(first.id, { method: 'efectivo' }, ADMIN);
    assert.deepEqual(services.orders.list({ status: 'pendiente' }).map((o) => o.id), [second.id]);
    assert.deepEqual(services.orders.list({ q: 'ana' }).map((o) => o.id), [first.id]);
    assert.deepEqual(services.orders.list({ q: '5550199' }).map((o) => o.id), [first.id]);
    assert.equal(services.orders.list()[0].id, second.id);
    assert.throws(() => services.orders.list({ status: 'x' }), ValidationError);
  });
});

describe('API HTTP de pedidos', () => {
  let admin;
  let server;
  let now;

  before(async () => {
    now = Date.UTC(2026, 11, 1, 15);
    admin = await createTestAdmin();
    server = await startTestServer({ admin: admin.config, clock: () => new Date(now) });
  });
  after(() => server.close());

  const loggedIn = async () => {
    const client = createClient(server.baseUrl);
    const res = await client.post('/api/admin/login', { email: admin.email, password: admin.password });
    assert.equal(res.status, 200);
    return client;
  };
  const shopper = async () => (await registerCustomer(server.baseUrl)).client;
  const buy = (client, input = {}) => client.post('/api/orders', { ...ORDER_CONTACT, lines: [{ sku: SKU_2, quantity: 1 }], ...input });

  test('el POST público devuelve 201 con solo id, estado y total (sin teléfono ni dirección)', async () => {
    const res = await buy(await shopper(), { delivery: 'envio', address: 'Av. Principal 5' });
    assert.equal(res.status, 201);
    assert.deepEqual(Object.keys(res.json).sort(), ['id', 'status', 'total']);
    assert.equal(res.json.status, 'pendiente');
    assert.ok(!res.text.includes(ORDER_CONTACT.phone) && !res.text.includes('Principal'));
  });

  test('datos faltantes o inválidos: 400 con la lista de campos', async () => {
    const client = await shopper();
    const res = await client.post('/api/orders', { lines: [{ sku: SKU_2, quantity: 1 }], delivery: 'envio' });
    assert.equal(res.status, 400);
    assert.ok(res.json.details.some((d) => d.startsWith('address')));
    assert.ok(!res.json.details.some((d) => d.startsWith('phone')), 'el teléfono sale de la cuenta');
    assert.equal((await buy(client, { lines: [{ sku: SKU_2, quantity: 51 }] })).status, 400);
  });

  test('gestión sin sesión de administración: 401 en listado, detalle, pago y estado (también con sesión de cliente)', async () => {
    const client = await shopper();
    const { id } = (await buy(client)).json;
    for (const [method, url, body] of [
      ['GET', '/api/orders', undefined], ['GET', `/api/orders/${id}`, undefined],
      ['POST', `/api/orders/${id}/payment`, { method: 'efectivo' }], ['PATCH', `/api/orders/${id}/status`, { status: 'cancelado' }],
    ]) {
      const res = await ({ GET: () => client.get(url), POST: () => client.post(url, body), PATCH: () => client.patch(url, body) })[method]();
      assert.equal(res.status, 401, `${method} ${url}`);
    }
    assert.equal((await (await loggedIn()).get(`/api/orders/${id}`)).json.status, 'pendiente');
  });

  test('ciclo con sesión: pago, enviado, entregado; transiciones inválidas dan 409', async () => {
    const admin1 = await loggedIn();
    const { id } = (await buy(await shopper())).json;

    assert.equal((await admin1.patch(`/api/orders/${id}/status`, { status: 'enviado' })).status, 409);
    assert.equal((await admin1.patch(`/api/orders/${id}/status`, { status: 'pagado' })).status, 400);
    assert.equal((await admin1.post(`/api/orders/${id}/payment`, { method: 'bitcoin' })).status, 400);

    const paid = await admin1.post(`/api/orders/${id}/payment`, { method: 'efectivo', reference: 'Recibo 12' });
    assert.equal(paid.status, 200);
    assert.deepEqual({ ...paid.json.payment, paidAt: undefined }, { method: 'efectivo', reference: 'Recibo 12', amount: 119, paidAt: undefined, actor: admin.email });
    assert.equal((await admin1.post(`/api/orders/${id}/payment`, { method: 'efectivo' })).status, 409);

    assert.equal((await admin1.patch(`/api/orders/${id}/status`, { status: 'enviado' })).json.status, 'enviado');
    assert.equal((await admin1.patch(`/api/orders/${id}/status`, { status: 'entregado' })).json.status, 'entregado');
    assert.equal((await admin1.patch(`/api/orders/${id}/status`, { status: 'cancelado' })).status, 409);
    assert.equal((await admin1.post('/api/orders/PD-9999/payment', { method: 'efectivo' })).status, 404);
  });

  test('cancelar por HTTP devuelve el stock y deja el movimiento visible; doble cancelación 409', async () => {
    const admin1 = await loggedIn();
    const before = (await admin1.get(`/api/parts/${SKU_2}`)).json.stock;
    const { id } = (await buy(await shopper(), { lines: [{ sku: SKU_2, quantity: 2 }] })).json;
    assert.equal((await admin1.get(`/api/parts/${SKU_2}`)).json.stock, before - 2);

    assert.equal((await admin1.patch(`/api/orders/${id}/status`, { status: 'cancelado' })).status, 200);
    assert.equal((await admin1.get(`/api/parts/${SKU_2}`)).json.stock, before);
    const entry = (await admin1.get(`/api/movements?sku=${SKU_2}&reason=entrada`)).json.find((m) => m.note.includes(id));
    assert.equal(entry.delta, 2);
    assert.equal((await admin1.patch(`/api/orders/${id}/status`, { status: 'cancelado' })).status, 409);
  });

  test('GET /api/orders filtra por estado y búsqueda; los antiguos salen entregados', async () => {
    const admin1 = await loggedIn();
    const zulema = await registerCustomer(server.baseUrl, { name: 'Zulema Test', phone: '849 555 0123' });
    const { id } = (await buy(zulema.client)).json;
    assert.deepEqual((await admin1.get('/api/orders?q=zulema')).json.map((o) => o.id), [id]);
    assert.deepEqual((await admin1.get('/api/orders?q=5550123')).json.map((o) => o.id), [id]);
    assert.ok((await admin1.get('/api/orders?status=pendiente')).json.every((o) => o.status === 'pendiente'));
    assert.equal((await admin1.get('/api/orders?status=raro')).status, 400);
    const legacy = (await admin1.get(`/api/orders/${LEGACY_ID}`)).json;
    assert.deepEqual([legacy.status, legacy.phone, legacy.delivery], ['entregado', '', '']);
  });

  test('CSRF: pago y cambio de estado con Origin ajeno reciben 403', async () => {
    const admin1 = await loggedIn();
    const { id } = (await buy(await shopper())).json;
    const headers = { Origin: 'http://sitio-malo.example' };
    assert.equal((await admin1.post(`/api/orders/${id}/payment`, { method: 'efectivo' }, { headers })).status, 403);
    assert.equal((await admin1.patch(`/api/orders/${id}/status`, { status: 'cancelado' }, { headers })).status, 403);
  });

  test('order.changed solo lo reciben los administradores', async () => {
    const admin1 = await loggedIn();
    const publicStream = await openEventStream(server.baseUrl);
    const adminStream = await openEventStream(server.baseUrl, { cookie: admin1.cookieValue() });
    try {
      await publicStream.waitFor('retry: 3000');
      await adminStream.waitFor('retry: 3000');
      await buy(await shopper());
      const received = await adminStream.waitFor('event: order.changed');
      assert.ok(!received.includes(ORDER_CONTACT.phone), 'sin datos del cliente');
      await publicStream.waitFor('event: stock.changed'); // se emite antes que order.changed
      assert.ok(!publicStream.received().includes('order.changed'));
    } finally {
      publicStream.close();
      adminStream.close();
    }
  });

  test('límite por IP: tras 10 pedidos en una hora responde 429 con Retry-After y se libera después', async () => {
    const client = await shopper();
    let last;
    let created = 0;
    for (let i = 0; i < 12; i += 1) {
      last = await buy(client, { lines: [{ sku: 'AC-ENG-0031', quantity: 1 }] });
      if (last.status === 201) created += 1;
      else break;
    }
    assert.equal(last.status, 429);
    assert.ok(created >= 1 && created <= 10);
    assert.ok(Number(last.headers.get('retry-after')) > 0);
    now += MS_PER_HOUR + 1000;
    assert.equal((await buy(client, { lines: [{ sku: 'AC-ENG-0031', quantity: 1 }] })).status, 201);
  });
});

describe('Pedidos sobre PostgreSQL (PGlite)', () => {
  test('compra, pago y cancelación quedan guardados y el stock vuelve', async () => {
    const db = new PGlite();
    const adapter = {
      query: (text, params) => db.query(text, params),
      transaction: (fn) => db.transaction((tx) => fn(tx)),
      async acquireLock() {},
      async close() {},
    };
    const store = await new PostgresStore({ db: adapter }).load({ seedFile: new URL('../data/seed.json', import.meta.url) });
    const services = createServices(store, {});
    const part = seed.parts.find((p) => p.stock >= 2);

    const { id } = await services.orders.placeOrder({ ...ORDER_CONTACT, lines: [{ sku: part.sku, quantity: 2 }] }, 'ip');
    await services.orders.registerPayment(id, { method: 'otro', reference: 'x' }, ADMIN);
    await services.orders.changeStatus(id, 'cancelado', ADMIN);

    const reopened = await new PostgresStore({ db: adapter }).load({ seedFile: new URL('../data/seed.json', import.meta.url) });
    const again = createServices(reopened, {});
    const stored = again.orders.get(id);
    assert.deepEqual(stored.history.map((h) => h.status), ['pendiente', 'pagado', 'cancelado']);
    assert.equal(again.catalog.getPart(part.sku, { admin: true }).stock, part.stock);
    await assert.rejects(again.orders.changeStatus(id, 'cancelado', ADMIN), ConflictError);
  });
});
