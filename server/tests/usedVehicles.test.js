import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { createServices } from '../src/app.js';
import { ValidationError, NotFoundError } from '../src/domain/errors.js';
import {
  createUsedVehicle, toPublicUsedVehicleView, parseUsedVehicleFilters, matchesUsedVehicleFilters,
} from '../src/domain/usedVehicle.js';
import { createTestAdmin, startTestServer, createClient, openEventStream, seed } from './testKit.js';

const CURRENT_YEAR = 2026;
const clock = () => new Date(CURRENT_YEAR, 10, 30, 18, 0);
const VALID = Object.freeze({ brand: 'Mazda', model: 'CX-5', year: 2018, mileage: 55000, price: 15500, description: 'SUV en excelente estado.' });
const SOLD_SKU = 'VH-0006';
const RESERVED_SKU = 'VH-0003';
const LOGIN_REQUIRED = 'Inicia sesión para continuar';

describe('Dominio: vehículo usado', () => {
  const create = (changes) => createUsedVehicle({ ...VALID, ...changes }, { currentYear: CURRENT_YEAR });
  const errorsOf = (changes) => {
    try {
      create(changes);
    } catch (error) {
      assert.ok(error instanceof ValidationError);
      return error.details;
    }
    return [];
  };

  test('normaliza: recorta textos, estado por defecto disponible, no modifica la entrada', () => {
    const input = Object.freeze({ ...VALID, brand: '  Mazda ' });
    const vehicle = createUsedVehicle(input, { currentYear: CURRENT_YEAR });
    assert.equal(vehicle.brand, 'Mazda');
    assert.equal(vehicle.status, 'disponible');
    assert.equal(input.brand, '  Mazda ');
  });

  test('año: entre 1950 y el año actual + 1', () => {
    assert.equal(create({ year: 1950 }).year, 1950);
    assert.equal(create({ year: CURRENT_YEAR + 1 }).year, CURRENT_YEAR + 1);
    for (const year of [1949, CURRENT_YEAR + 2, 2018.5, '2018', null, undefined]) {
      assert.match(errorsOf({ year }).join(), /year debe ser un entero entre 1950 y 2027/, String(year));
    }
  });

  test('millaje: entero ≥ 0', () => {
    assert.equal(create({ mileage: 0 }).mileage, 0);
    for (const mileage of [-1, 10.5, '100', null, Number.NaN]) {
      assert.match(errorsOf({ mileage }).join(), /mileage debe ser un entero ≥ 0/, String(mileage));
    }
  });

  test('precio: número > 0', () => {
    for (const price of [0, -5, '100', null, Number.POSITIVE_INFINITY]) {
      assert.match(errorsOf({ price }).join(), /price debe ser un número mayor que 0/, String(price));
    }
  });

  test('marca, modelo y descripción: obligatorios, texto y con longitud máxima', () => {
    for (const field of ['brand', 'model', 'description']) {
      assert.match(errorsOf({ [field]: '   ' }).join(), new RegExp(`${field} es obligatorio`));
      assert.match(errorsOf({ [field]: 42 }).join(), new RegExp(`${field} es obligatorio`));
    }
    assert.match(errorsOf({ brand: 'x'.repeat(41) }).join(), /brand no puede superar 40/);
    assert.match(errorsOf({ model: 'x'.repeat(61) }).join(), /model no puede superar 60/);
    assert.match(errorsOf({ description: 'x'.repeat(1001) }).join(), /description no puede superar 1000/);
  });

  test('estado: solo los permitidos', () => {
    assert.match(errorsOf({ status: 'robado' }).join(), /status debe ser uno de: disponible, reservado, vendido/);
    assert.equal(create({ status: 'reservado' }).status, 'reservado');
  });

  test('cuerpo no objeto: 400', () => {
    for (const body of [null, 'x', [], 5]) {
      assert.throws(() => createUsedVehicle(body, { currentYear: CURRENT_YEAR }), ValidationError);
    }
  });

  test('la vista pública no trae fechas internas', () => {
    const view = toPublicUsedVehicleView({ ...VALID, sku: 'VH-0009', status: 'disponible', createdAt: 'a', updatedAt: 'b' });
    assert.deepEqual(Object.keys(view).sort(), ['brand', 'description', 'mileage', 'model', 'price', 'sku', 'status', 'year']);
  });

  test('filtros: valida números y estado, y filtra por marca, año y precio', () => {
    assert.throws(() => parseUsedVehicleFilters({ minYear: 'abc' }), ValidationError);
    assert.throws(() => parseUsedVehicleFilters({ status: 'x' }), ValidationError);
    const vehicle = { ...VALID, sku: 'VH-0001', status: 'disponible' };
    const matches = (query) => matchesUsedVehicleFilters(vehicle, parseUsedVehicleFilters(query));
    assert.ok(matches({}));
    assert.ok(matches({ brand: 'mazda', minYear: '2015', maxYear: '2018', minPrice: '15000', maxPrice: '15500' }));
    assert.ok(!matches({ brand: 'Honda' }));
    assert.ok(!matches({ minYear: '2019' }));
    assert.ok(!matches({ maxPrice: '15000' }));
  });
});

describe('Servicio: vehículos usados', () => {
  let services;
  const emitted = [];
  const freshServices = () => {
    const created = createServices(new JsonStore({ initialData: seed }), { clock });
    created.events.subscribe((event) => emitted.push(event));
    return created;
  };

  test('semilla: 14 ejemplos, la lista pública oculta el vendido', () => {
    services = freshServices();
    assert.equal(services.usedVehicles.list({}, { admin: true }).total, 14);
    const { items, total } = services.usedVehicles.list();
    assert.equal(total, 13);
    assert.ok(!items.some((vehicle) => vehicle.sku === SOLD_SKU));
    assert.ok(items.every((vehicle) => !('updatedAt' in vehicle) && !('createdAt' in vehicle)));
  });

  test('un vendido es 404 en público y visible con sesión', () => {
    services = freshServices();
    assert.throws(() => services.usedVehicles.get(SOLD_SKU), NotFoundError);
    assert.equal(services.usedVehicles.get(SOLD_SKU, { admin: true }).status, 'vendido');
    assert.throws(() => services.usedVehicles.list({ status: 'vendido' }), ValidationError);
  });

  test('alta: SKU consecutivo VH-0015, fechas y evento; no sale ninguna fecha en la lista pública', async () => {
    services = freshServices();
    emitted.length = 0;
    const created = await services.usedVehicles.create(VALID);
    assert.equal(created.sku, 'VH-0015');
    assert.equal(created.status, 'disponible');
    assert.equal(created.createdAt, created.updatedAt);
    assert.deepEqual(emitted.map((e) => [e.type, e.payload.reason, e.payload.sku]), [['usedVehicle.changed', 'created', 'VH-0015']]);
  });

  test('edición conserva SKU, estado y fecha de alta; actualiza updatedAt', async () => {
    services = freshServices();
    const before = services.usedVehicles.get(RESERVED_SKU, { admin: true });
    const later = createServices(new JsonStore({ initialData: seed }), { clock: () => new Date(CURRENT_YEAR, 11, 1) });
    const updated = await later.usedVehicles.update(RESERVED_SKU, { ...VALID, price: 14000 });
    assert.equal(updated.sku, RESERVED_SKU);
    assert.equal(updated.status, 'reservado');
    assert.equal(updated.createdAt, before.createdAt);
    assert.notEqual(updated.updatedAt, before.updatedAt);
    assert.equal(updated.price, 14000);
  });

  test('edición inválida o de un SKU inexistente falla sin cambiar nada', async () => {
    services = freshServices();
    await assert.rejects(services.usedVehicles.update(RESERVED_SKU, { ...VALID, year: 1900 }), ValidationError);
    await assert.rejects(services.usedVehicles.update('VH-9999', VALID), NotFoundError);
    assert.equal(services.usedVehicles.get(RESERVED_SKU, { admin: true }).brand, 'Ford');
  });

  test('cambio de estado: marcar vendido lo saca de la lista pública; estado inválido es 400', async () => {
    services = freshServices();
    await services.usedVehicles.changeStatus('VH-0001', 'vendido');
    assert.ok(!services.usedVehicles.list().items.some((v) => v.sku === 'VH-0001'));
    await assert.rejects(services.usedVehicles.changeStatus('VH-0001', 'regalado'), ValidationError);
    await assert.rejects(services.usedVehicles.changeStatus('VH-9999', 'vendido'), NotFoundError);
  });

  test('eliminar quita el vehículo; repetir da 404', async () => {
    services = freshServices();
    await services.usedVehicles.remove('VH-0002');
    await assert.rejects(services.usedVehicles.remove('VH-0002'), NotFoundError);
  });
});

describe('Migración: colección usedVehicles ausente en un db.json existente', () => {
  let dir;
  before(() => { dir = mkdtempSync(path.join(tmpdir(), 'autocore-migration-')); });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const seedFile = new URL('../data/seed.json', import.meta.url);

  test('completa usedVehicles y su contador desde el seed sin tocar las demás colecciones', async () => {
    const file = path.join(dir, 'old-db.json');
    const old = {
      meta: { counters: { PD: 5, QJ: 2 } },
      parts: [{ sku: 'X-1', name: 'Pieza propia del dueño' }],
      orders: [{ id: 'PD-0005' }], complaints: [], requests: [], movements: [],
    };
    writeFileSync(file, JSON.stringify(old));
    const store = await new JsonStore({ filePath: file }).load({ seedFile });

    assert.deepEqual(store.collection('parts'), old.parts);
    assert.deepEqual(store.collection('orders'), old.orders);
    assert.equal(store.collection('usedVehicles').length, 14);
    assert.equal(store.nextId('PD'), 'PD-0006', 'los contadores existentes se respetan');
    assert.equal(store.nextId('VH'), 'VH-0015');

    const persisted = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(persisted.usedVehicles.length, 14);
    assert.deepEqual(persisted.parts, old.parts);
  });

  test('si la colección ya existe (aunque vacía), no se resiembra entera: solo recibe el lote nuevo, una vez', async () => {
    const file = path.join(dir, 'new-db.json');
    writeFileSync(file, JSON.stringify({ meta: { counters: { VH: 3 } }, parts: [], usedVehicles: [] }));
    const store = await new JsonStore({ filePath: file }).load({ seedFile });
    assert.deepEqual(store.collection('usedVehicles').map((v) => v.sku), seed.meta.vehicleBatches['2026-12-lote-2']);
    assert.equal(store.nextId('VH'), 'VH-0015');
  });

  test('sin archivo, se crea desde el seed con los 14 ejemplos', async () => {
    const store = await new JsonStore({ filePath: path.join(dir, 'missing.json') }).load({ seedFile });
    assert.equal(store.collection('usedVehicles').length, 14);
  });
});

describe('API HTTP: /api/used-vehicles', () => {
  let admin;
  let server;
  before(async () => {
    admin = await createTestAdmin();
    server = await startTestServer({ admin: admin.config, clock });
  });
  after(() => server.close());

  const loggedIn = async () => {
    const client = createClient(server.baseUrl);
    const res = await client.post('/api/admin/login', { email: admin.email, password: admin.password });
    assert.equal(res.status, 200);
    return client;
  };

  test('lectura pública sin sesión: 13 vehículos, sin vendidos ni fechas', async () => {
    const res = await createClient(server.baseUrl).get('/api/used-vehicles');
    assert.equal(res.status, 200);
    assert.equal(res.json.total, 13);
    assert.ok(res.json.items.every((v) => v.status !== 'vendido' && !('updatedAt' in v) && !('createdAt' in v)));
    assert.ok(res.json.items.some((v) => v.status === 'reservado'));
  });

  test('filtros públicos: marca, año y precio; 400 con valores inválidos', async () => {
    const client = createClient(server.baseUrl);
    const byBrand = await client.get('/api/used-vehicles?brand=Toyota');
    assert.deepEqual(byBrand.json.items.map((v) => v.sku), ['VH-0001']);
    const byYear = await client.get('/api/used-vehicles?minYear=2017');
    assert.ok(byYear.json.items.every((v) => v.year >= 2017));
    const byPrice = await client.get('/api/used-vehicles?maxPrice=12000');
    assert.deepEqual(byPrice.json.items.map((v) => v.sku).sort(), ['VH-0005', 'VH-0007', 'VH-0011', 'VH-0014']);
    assert.equal((await client.get('/api/used-vehicles?minYear=abc')).status, 400);
    assert.equal((await client.get('/api/used-vehicles?status=vendido')).status, 400);
  });

  test('GET por SKU: público sí, vendido 404 sin sesión y 200 con sesión', async () => {
    const anonymous = createClient(server.baseUrl);
    assert.equal((await anonymous.get('/api/used-vehicles/vh-0001')).status, 200);
    assert.equal((await anonymous.get(`/api/used-vehicles/${SOLD_SKU}`)).status, 404);
    assert.equal((await anonymous.get('/api/used-vehicles/VH-9999')).status, 404);
    const client = await loggedIn();
    const sold = await client.get(`/api/used-vehicles/${SOLD_SKU}`);
    assert.equal(sold.status, 200);
    assert.ok(sold.json.updatedAt);
  });

  test('con sesión la lista incluye vendidos y fechas', async () => {
    const client = await loggedIn();
    const res = await client.get('/api/used-vehicles');
    assert.equal(res.json.total, 14);
    assert.ok(res.json.items.every((v) => v.createdAt && v.updatedAt));
  });

  test('escritura sin sesión: 401 en cada ruta y nada cambia', async () => {
    const client = createClient(server.baseUrl);
    const calls = [
      client.post('/api/used-vehicles', VALID),
      client.put('/api/used-vehicles/VH-0001', VALID),
      client.patch('/api/used-vehicles/VH-0001/status', { status: 'vendido' }),
      client.delete('/api/used-vehicles/VH-0001'),
    ];
    for (const res of await Promise.all(calls)) {
      assert.equal(res.status, 401);
      assert.equal(res.json.error, LOGIN_REQUIRED);
    }
    assert.equal((await client.get('/api/used-vehicles/VH-0001')).status, 200);
  });

  test('CSRF: una escritura con Origin ajeno recibe 403 aun con sesión', async () => {
    const client = await loggedIn();
    const res = await client.post('/api/used-vehicles', VALID, { headers: { Origin: 'http://evil.example' } });
    assert.equal(res.status, 403);
  });

  test('ciclo completo con sesión: alta, edición, estado y baja', async () => {
    const client = await loggedIn();
    const created = await client.post('/api/used-vehicles', VALID);
    assert.equal(created.status, 201);
    const { sku } = created.json;
    assert.match(sku, /^VH-\d{4}$/);

    const edited = await client.put(`/api/used-vehicles/${sku}`, { ...VALID, mileage: 56000 });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.mileage, 56000);

    const reserved = await client.patch(`/api/used-vehicles/${sku}/status`, { status: 'reservado' });
    assert.equal(reserved.json.status, 'reservado');
    const anonymous = createClient(server.baseUrl);
    assert.equal((await anonymous.get(`/api/used-vehicles/${sku}`)).json.status, 'reservado');

    await client.patch(`/api/used-vehicles/${sku}/status`, { status: 'vendido' });
    assert.equal((await anonymous.get(`/api/used-vehicles/${sku}`)).status, 404);

    assert.equal((await client.delete(`/api/used-vehicles/${sku}`)).status, 204);
    assert.equal((await client.get(`/api/used-vehicles/${sku}`)).status, 404);
  });

  test('validación: 400 claros en alta, edición y cambio de estado', async () => {
    const client = await loggedIn();
    const cases = [
      [{ ...VALID, year: 1949 }, /year/], [{ ...VALID, year: 2028 }, /year/],
      [{ ...VALID, mileage: -1 }, /mileage/], [{ ...VALID, mileage: 1.5 }, /mileage/],
      [{ ...VALID, price: 0 }, /price/], [{ ...VALID, brand: '' }, /brand/],
      [{ ...VALID, model: 'x'.repeat(61) }, /model/], [{ ...VALID, description: '' }, /description/],
      [{ ...VALID, status: 'robado' }, /status/],
    ];
    for (const [body, pattern] of cases) {
      const res = await client.post('/api/used-vehicles', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.json.details.join(), pattern);
    }
    assert.equal((await client.put('/api/used-vehicles/VH-0001', { ...VALID, price: -1 })).status, 400);
    assert.equal((await client.patch('/api/used-vehicles/VH-0001/status', { status: 'x' })).status, 400);
    assert.equal((await client.patch('/api/used-vehicles/VH-0001/status', {})).status, 400);
    assert.equal((await client.put('/api/used-vehicles/VH-9999', VALID)).status, 404);
    assert.equal((await client.delete('/api/used-vehicles/VH-9999')).status, 404);
  });

  test('/api/vehicles (buscador de piezas) no se ve afectado', async () => {
    const res = await createClient(server.baseUrl).get('/api/vehicles');
    assert.equal(res.status, 200);
    assert.ok(res.json.some((entry) => entry.brand === 'Toyota' && Array.isArray(entry.models)));
  });

  test('SSE: un cambio emite usedVehicle.changed sin datos internos', async () => {
    const client = await loggedIn();
    const stream = await openEventStream(server.baseUrl);
    await client.patch('/api/used-vehicles/VH-0004/status', { status: 'reservado' });
    const received = await stream.waitFor('event: usedVehicle.changed');
    assert.match(received, /"reason":"status","sku":"VH-0004"/);
    assert.ok(!received.includes('price'));
    stream.close();
  });
});
