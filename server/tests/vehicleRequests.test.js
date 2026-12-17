import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import {
  createTestAdmin, startTestServer, createClient, registerCustomer, openEventStream, seed,
} from './testKit.js';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { PostgresStore } from '../src/repositories/postgresStore.js';
import { createRepositories } from '../src/repositories/index.js';
import { createServices } from '../src/app.js';
import {
  validateVehicleRequestInput, validateVehicleRequestStatus, canTransitionVehicleRequest, withVehicleRequestStatus,
  newVehicleRequestRecord, toCustomerVehicleRequestView, toStaffVehicleRequestView, parseVehicleRequestFilters,
  VEHICLE_REQUEST_STATUS, VEHICLE_REQUEST_MESSAGE_MAX_LENGTH,
} from '../src/domain/vehicleRequest.js';
import { ValidationError, ConflictError, NotFoundError, TooManyRequestsError } from '../src/domain/errors.js';

const AVAILABLE_SKU = 'VH-0001';
const RESERVED_SKU = 'VH-0003';
const SOLD_SKU = 'VH-0006';
const AT = '2026-12-01T10:00:00.000Z';
const strongPassword = () => `${randomBytes(9).toString('hex')}Aa1`;

// ---------------------------------------------------------------------------------------------
describe('Dominio de solicitudes de compra', () => {
  test('el mensaje es opcional, se recorta y admite hasta 300 caracteres', () => {
    assert.deepEqual(validateVehicleRequestInput(undefined), { message: '' });
    assert.deepEqual(validateVehicleRequestInput({}), { message: '' });
    assert.deepEqual(validateVehicleRequestInput({ message: null }), { message: '' });
    assert.deepEqual(validateVehicleRequestInput({ message: '  Me interesa  ' }), { message: 'Me interesa' });
    assert.equal(validateVehicleRequestInput({ message: 'x'.repeat(VEHICLE_REQUEST_MESSAGE_MAX_LENGTH) }).message.length, 300);
  });

  test('rechaza mensajes largos o no textuales y cualquier campo extra', () => {
    const bad = [
      { message: 'x'.repeat(301) }, { message: 5 }, { message: {} }, { message: ['a'] },
      { status: 'cerrada' }, { customerId: 'CL-0001' }, { message: 'hola', sku: 'VH-0002' }, { id: 'SV-0001' }, [], 'texto',
    ];
    for (const input of bad) assert.throws(() => validateVehicleRequestInput(input), ValidationError, JSON.stringify(input));
    try {
      validateVehicleRequestInput({ status: 'cerrada', message: 'x'.repeat(301) });
    } catch (error) {
      assert.equal(error.details.length, 2, 'lista los dos problemas');
    }
  });

  test('transiciones: recibida → contactada → cerrada; descartada y cerrada son finales', () => {
    const { RECEIVED, CONTACTED, CLOSED, DISCARDED } = VEHICLE_REQUEST_STATUS;
    assert.equal(canTransitionVehicleRequest(RECEIVED, CONTACTED), true);
    assert.equal(canTransitionVehicleRequest(RECEIVED, CLOSED), true);
    assert.equal(canTransitionVehicleRequest(RECEIVED, DISCARDED), true);
    assert.equal(canTransitionVehicleRequest(CONTACTED, CLOSED), true);
    assert.equal(canTransitionVehicleRequest(CONTACTED, RECEIVED), false);
    assert.equal(canTransitionVehicleRequest(CLOSED, CONTACTED), false);
    assert.equal(canTransitionVehicleRequest(DISCARDED, RECEIVED), false);
    assert.equal(canTransitionVehicleRequest('rara', CLOSED), false);
    assert.throws(() => validateVehicleRequestStatus('rara'), ValidationError);
    assert.equal(validateVehicleRequestStatus(CLOSED), CLOSED);
  });

  test('withVehicleRequestStatus es puro: devuelve un objeto nuevo con historial y lanza 409 si no procede', () => {
    const record = newVehicleRequestRecord({ vehicle: seed.usedVehicles[0], customerId: 'CL-0001', message: 'hola' }, { at: AT });
    const frozen = Object.freeze({ ...record, history: Object.freeze([...record.history]) });
    const moved = withVehicleRequestStatus(frozen, 'contactada', { at: '2026-12-02T00:00:00.000Z', actor: 'ana' });
    assert.equal(frozen.status, 'recibida');
    assert.equal(moved.status, 'contactada');
    assert.deepEqual(moved.history.map((h) => [h.status, h.actor]), [['recibida', 'cliente'], ['contactada', 'ana']]);
    assert.throws(() => withVehicleRequestStatus(moved, 'recibida', { at: AT, actor: 'ana' }), ConflictError);
  });

  test('la vista del cliente no lleva historial ni cliente; la del personal añade el contacto', () => {
    const record = { id: 'SV-0001', ...newVehicleRequestRecord({ vehicle: seed.usedVehicles[0], customerId: 'CL-0001', message: '' }, { at: AT }) };
    const mine = toCustomerVehicleRequestView(record);
    assert.deepEqual(Object.keys(mine).sort(), ['createdAt', 'id', 'message', 'sku', 'status', 'updatedAt', 'vehicle']);
    assert.deepEqual(mine.vehicle, { brand: 'Toyota', model: 'Corolla', year: 2017 });
    const staff = toStaffVehicleRequestView(record, { id: 'CL-0001', name: 'Ana', email: 'a@x.test', phone: '809-555-0100', passwordHash: 'secreto' });
    assert.deepEqual(staff.customer, { id: 'CL-0001', name: 'Ana', email: 'a@x.test', phone: '809-555-0100' });
    assert.equal(JSON.stringify(staff).includes('secreto'), false);
    assert.equal(toStaffVehicleRequestView(record, undefined).customer.id, 'CL-0001', 'cuenta inexistente: no rompe');
  });

  test('filtros del personal: status opcional y validado', () => {
    assert.deepEqual(parseVehicleRequestFilters({}), { status: '' });
    assert.deepEqual(parseVehicleRequestFilters({ status: 'recibida' }), { status: 'recibida' });
    assert.throws(() => parseVehicleRequestFilters({ status: 'x' }), ValidationError);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Servicio de solicitudes de compra', () => {
  let now;
  const clock = () => new Date(now);
  let services;
  let events;
  let ana;
  let beto;

  const setup = async (limits = {}) => {
    now = Date.UTC(2026, 11, 1, 10, 0, 0);
    const store = new JsonStore({ initialData: seed });
    services = createServices(store, { clock, limits: { registrations: 1000, ...limits } });
    events = [];
    services.events.subscribe((event) => events.push(event));
    ana = await services.customers.register({ name: 'Ana', email: 'ana@prueba.test', phone: '809-555-0101', password: strongPassword() }, 'ip-a');
    beto = await services.customers.register({ name: 'Beto', email: 'beto@prueba.test', phone: '809-555-0102', password: strongPassword() }, 'ip-b');
  };

  test('crea la solicitud: id SV-0001, estado recibida, copia del vehículo y evento sin datos del cliente', async () => {
    await setup();
    const created = await services.vehicleRequests.create(AVAILABLE_SKU, { message: ' Quiero verlo el sábado ' }, ana);
    assert.equal(created.id, 'SV-0001');
    assert.equal(created.status, 'recibida');
    assert.equal(created.message, 'Quiero verlo el sábado');
    assert.deepEqual(created.vehicle, { brand: 'Toyota', model: 'Corolla', year: 2017 });
    assert.equal(created.createdAt, '2026-12-01T10:00:00.000Z');
    assert.deepEqual(events.map((e) => [e.type, e.payload.reason, e.payload.id, e.payload.status]), [['vehicleRequest.changed', 'created', 'SV-0001', 'recibida']]);
    assert.equal(JSON.stringify(events[0].payload).includes('Ana'), false);
    assert.equal((await services.vehicleRequests.create('VH-0002', {}, ana)).id, 'SV-0002');
  });

  test('vehículo inexistente o vendido: 404; reservado: 409; el cuerpo inválido no gasta cupo', async () => {
    await setup({ vehicleRequests: 3 });
    await assert.rejects(services.vehicleRequests.create('VH-9999', {}, ana), NotFoundError);
    await assert.rejects(services.vehicleRequests.create(SOLD_SKU, {}, ana), NotFoundError);
    await assert.rejects(services.vehicleRequests.create(RESERVED_SKU, {}, beto), ConflictError);
    for (let i = 0; i < 5; i += 1) await assert.rejects(services.vehicleRequests.create(AVAILABLE_SKU, { status: 'x' }, ana), ValidationError);
    assert.equal((await services.vehicleRequests.create(AVAILABLE_SKU, {}, ana)).status, 'recibida');
  });

  test('una sola solicitud abierta por cliente y vehículo (409); otro cliente sí puede; cerrada permite otra', async () => {
    await setup();
    const first = await services.vehicleRequests.create(AVAILABLE_SKU, {}, ana);
    await assert.rejects(services.vehicleRequests.create(AVAILABLE_SKU, {}, ana), ConflictError);
    await services.vehicleRequests.create(AVAILABLE_SKU, {}, beto);
    await services.vehicleRequests.changeStatus(first.id, 'contactada', 'ana');
    await assert.rejects(services.vehicleRequests.create(AVAILABLE_SKU, {}, ana), ConflictError, 'contactada sigue abierta');
    await services.vehicleRequests.changeStatus(first.id, 'descartada', 'ana');
    assert.equal((await services.vehicleRequests.create(AVAILABLE_SKU, {}, ana)).status, 'recibida');
  });

  test('límite por cliente: la 11.ª en una hora da 429 con Retry-After y se libera después', async () => {
    await setup();
    for (let i = 0; i < 10; i += 1) {
      // Se alternan los vehículos y se descartan para no chocar con el 409 de duplicado.
      const request = await services.vehicleRequests.create(AVAILABLE_SKU, {}, ana);
      await services.vehicleRequests.changeStatus(request.id, 'descartada', 'x');
    }
    await assert.rejects(services.vehicleRequests.create(AVAILABLE_SKU, {}, ana), (error) => error instanceof TooManyRequestsError && error.retryAfterSeconds > 0);
    assert.equal((await services.vehicleRequests.create(AVAILABLE_SKU, {}, beto)).status, 'recibida', 'el cupo es por cliente');
    now += 61 * 60 * 1000;
    assert.equal((await services.vehicleRequests.create(AVAILABLE_SKU, {}, ana)).status, 'recibida');
  });

  test('listFor devuelve solo las del cliente, recientes primero y sin datos internos', async () => {
    await setup();
    await services.vehicleRequests.create('VH-0001', {}, ana);
    now += 1000;
    await services.vehicleRequests.create('VH-0002', {}, ana);
    await services.vehicleRequests.create('VH-0004', {}, beto);
    const mine = services.vehicleRequests.listFor(ana.id);
    assert.deepEqual(mine.map((r) => r.sku), ['VH-0002', 'VH-0001']);
    assert.ok(mine.every((r) => !('customerId' in r) && !('history' in r) && !('customer' in r)));
    assert.deepEqual(services.vehicleRequests.listFor('CL-9999'), []);
  });

  test('list (personal): con contacto del cliente y filtro por estado; changeStatus valida y avisa', async () => {
    await setup();
    const a = await services.vehicleRequests.create('VH-0001', { message: 'hola' }, ana);
    await services.vehicleRequests.create('VH-0002', {}, beto);
    events.length = 0;
    const moved = await services.vehicleRequests.changeStatus(a.id, 'contactada', 'vendedor.uno');
    assert.equal(moved.status, 'contactada');
    assert.deepEqual(moved.customer, { id: ana.id, name: 'Ana', email: 'ana@prueba.test', phone: '809-555-0101' });
    assert.deepEqual(moved.history.map((h) => [h.status, h.actor]), [['recibida', 'cliente'], ['contactada', 'vendedor.uno']]);
    assert.deepEqual(events.map((e) => [e.payload.reason, e.payload.status]), [['status', 'contactada']]);

    const all = services.vehicleRequests.list();
    assert.equal(all.total, 2);
    assert.equal(JSON.stringify(all).includes('passwordHash'), false);
    assert.deepEqual(services.vehicleRequests.list({ status: 'recibida' }).items.map((r) => r.customer.name), ['Beto']);
    assert.throws(() => services.vehicleRequests.list({ status: 'x' }), ValidationError);

    await assert.rejects(services.vehicleRequests.changeStatus(a.id, 'recibida', 'x'), ConflictError);
    await assert.rejects(services.vehicleRequests.changeStatus(a.id, 'rara', 'x'), ValidationError);
    await assert.rejects(services.vehicleRequests.changeStatus('SV-9999', 'cerrada', 'x'), NotFoundError);
    await services.vehicleRequests.changeStatus(a.id, 'cerrada', 'x');
    await assert.rejects(services.vehicleRequests.changeStatus(a.id, 'descartada', 'x'), ConflictError, 'cerrada es final');
  });

  test('la solicitud conserva los datos del vehículo aunque este se edite o se borre', async () => {
    await setup();
    const created = await services.vehicleRequests.create('VH-0001', {}, ana);
    await services.usedVehicles.remove('VH-0001');
    const [mine] = services.vehicleRequests.listFor(ana.id);
    assert.equal(mine.id, created.id);
    assert.equal(mine.vehicle.model, 'Corolla');
  });
});

// ---------------------------------------------------------------------------------------------
describe('API HTTP: solicitudes de compra de vehículos', () => {
  let admin;
  let server;
  let owner;
  let seller;
  let anonymous;

  before(async () => {
    admin = await createTestAdmin();
    server = await startTestServer({ admin: admin.config, heartbeatMs: 50 });
    anonymous = createClient(server.baseUrl);
    owner = createClient(server.baseUrl);
    assert.equal((await owner.post('/api/admin/login', { email: admin.email, password: admin.password })).status, 200);
    const password = strongPassword();
    assert.equal((await owner.post('/api/users', { username: 'vendedor.sv', displayName: 'Vendedora', role: 'vendedor', password })).status, 201);
    seller = createClient(server.baseUrl);
    assert.equal((await seller.post('/api/admin/login', { email: 'vendedor.sv', password })).status, 200);
  });
  after(() => server.close());

  const request = (client, sku, body = {}) => client.post(`/api/used-vehicles/${sku}/requests`, body);

  test('flujo completo: el cliente envía, ve la suya, el personal la ve con contacto y la avanza', async () => {
    const { client, data, profile } = await registerCustomer(server.baseUrl);
    const sent = await request(client, 'vh-0004', { message: 'Puedo ir mañana' });
    assert.equal(sent.status, 201);
    assert.equal(sent.json.status, 'recibida');
    assert.deepEqual(Object.keys(sent.json).sort(), ['createdAt', 'id', 'message', 'sku', 'status', 'updatedAt', 'vehicle']);

    const mine = await client.get('/api/my/vehicle-requests');
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.json.map((r) => r.id), [sent.json.id]);

    const listed = await owner.get('/api/vehicle-requests');
    const found = listed.json.items.find((r) => r.id === sent.json.id);
    assert.deepEqual(found.customer, { id: profile.id, name: data.name, email: data.email.toLowerCase(), phone: data.phone });
    assert.equal(found.message, 'Puedo ir mañana');
    assert.equal(listed.text.includes('passwordHash'), false);

    const contacted = await seller.patch(`/api/vehicle-requests/${sent.json.id.toLowerCase()}`, { status: 'contactada' });
    assert.equal(contacted.status, 200);
    assert.equal(contacted.json.history.at(-1).actor, 'vendedor.sv');
    assert.equal((await client.get('/api/my/vehicle-requests')).json[0].status, 'contactada');
    assert.equal((await owner.get('/api/vehicle-requests?status=contactada')).json.items.some((r) => r.id === sent.json.id), true);
  });

  test('segunda solicitud abierta por el mismo vehículo: 409; reservado: 409; vendido e inexistente: 404', async () => {
    const { client } = await registerCustomer(server.baseUrl);
    assert.equal((await request(client, 'VH-0002')).status, 201);
    const twice = await request(client, 'VH-0002');
    assert.equal(twice.status, 409);
    assert.match(twice.json.error, /Ya enviaste/);
    assert.equal((await request(client, RESERVED_SKU)).status, 409);
    assert.equal((await request(client, SOLD_SKU)).status, 404);
    assert.equal((await request(client, 'VH-9999')).status, 404);
  });

  test('el cliente no puede mandar campos extra ni mensajes largos (400) y sin sesión es 401', async () => {
    const { client } = await registerCustomer(server.baseUrl);
    for (const body of [{ status: 'cerrada' }, { customerId: 'CL-0001' }, { message: 'x'.repeat(301) }, { message: 3 }]) {
      assert.equal((await request(client, 'VH-0005', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await request(anonymous, 'VH-0005')).status, 401);
    assert.equal((await anonymous.get('/api/my/vehicle-requests')).status, 401);
  });

  test('el personal no puede solicitar (403 con mensaje claro) y el cliente no ve ni gestiona la lista del personal', async () => {
    const blocked = await request(owner, 'VH-0005');
    assert.equal(blocked.status, 403);
    assert.match(blocked.json.error, /cuentas de cliente/);
    assert.equal((await request(seller, 'VH-0005')).status, 403);
    const { client } = await registerCustomer(server.baseUrl);
    assert.equal((await client.get('/api/vehicle-requests')).status, 401);
    assert.equal((await client.patch('/api/vehicle-requests/SV-0001', { status: 'cerrada' })).status, 401);
    assert.equal((await anonymous.get('/api/vehicle-requests')).status, 401);
  });

  test('un cliente solo ve sus solicitudes, no las de otro', async () => {
    const one = await registerCustomer(server.baseUrl);
    const other = await registerCustomer(server.baseUrl);
    const sent = await request(one.client, 'VH-0007');
    assert.equal(sent.status, 201);
    assert.deepEqual((await other.client.get('/api/my/vehicle-requests')).json, []);
    assert.equal((await one.client.get('/api/my/vehicle-requests')).json.length, 1);
  });

  test('PATCH: 400 con estado inválido, 404 inexistente, 409 con transición imposible', async () => {
    const { client } = await registerCustomer(server.baseUrl);
    const { id } = (await request(client, 'VH-0008')).json;
    assert.equal((await owner.patch(`/api/vehicle-requests/${id}`, { status: 'rara' })).status, 400);
    assert.equal((await owner.patch(`/api/vehicle-requests/${id}`, {})).status, 400);
    assert.equal((await owner.patch('/api/vehicle-requests/SV-9999', { status: 'cerrada' })).status, 404);
    assert.equal((await owner.patch(`/api/vehicle-requests/${id}`, { status: 'recibida' })).status, 409);
    assert.equal((await owner.patch(`/api/vehicle-requests/${id}`, { status: 'cerrada' })).status, 200);
    assert.equal((await owner.patch(`/api/vehicle-requests/${id}`, { status: 'contactada' })).status, 409);
    assert.equal((await owner.get('/api/vehicle-requests?status=nada')).status, 400);
  });

  test('límite: la 11.ª solicitud de un cliente en una hora da 429 con Retry-After', async () => {
    const { client } = await registerCustomer(server.baseUrl);
    for (const sku of ['VH-0001', 'VH-0002', 'VH-0004', 'VH-0005', 'VH-0007', 'VH-0008', 'VH-0009', 'VH-0010', 'VH-0011', 'VH-0013']) {
      assert.equal((await request(client, sku)).status, 201, sku);
    }
    const blocked = await request(client, 'VH-0014');
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  });

  test('vehicleRequest.changed solo lo reciben los administradores y no lleva datos del cliente', async () => {
    const publicStream = await openEventStream(server.baseUrl);
    const adminStream = await openEventStream(server.baseUrl, { cookie: owner.cookieValue() });
    try {
      await publicStream.waitFor('retry: 3000');
      await adminStream.waitFor('retry: 3000');
      const { client, data } = await registerCustomer(server.baseUrl);
      await request(client, 'VH-0014', { message: 'privado' });
      const received = await adminStream.waitFor('event: vehicleRequest.changed');
      assert.equal(received.includes(data.name), false);
      assert.equal(received.includes('privado'), false);
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(publicStream.received().includes('vehicleRequest'), false);
    } finally {
      publicStream.close();
      adminStream.close();
    }
  });

  test('el Dueño sigue pudiendo crear, editar y borrar vehículos y piezas', async () => {
    const created = await owner.post('/api/used-vehicles', {
      brand: 'Fiat', model: 'Uno', year: 2010, mileage: 1000, price: 3000, description: 'Prueba de regresión',
    });
    assert.equal(created.status, 201);
    assert.equal((await owner.patch(`/api/used-vehicles/${created.json.sku}/status`, { status: 'reservado' })).status, 200);
    assert.equal((await owner.delete(`/api/used-vehicles/${created.json.sku}`)).status, 204);
    const sku = seed.parts[0].sku;
    assert.equal((await owner.post(`/api/parts/${sku}/stock`, { delta: 1, reason: 'entrada' })).status, 200);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Persistencia de las solicitudes', () => {
  test('JsonStore: la colección existe vacía en bases antiguas y guarda las solicitudes', async () => {
    const repos = createRepositories(new JsonStore({ initialData: seed }));
    assert.deepEqual(repos.vehicleRequests.findAll(), []);
    const created = await repos.vehicleRequests.create({ sku: 'VH-0001' });
    assert.equal(created.id, 'SV-0001');
  });

  test('PostgresStore: las solicitudes y su contador SV sobreviven a un reinicio', async () => {
    const shared = new PGlite();
    const db = () => ({
      query: (text, params) => shared.query(text, params),
      transaction: (fn) => shared.transaction((tx) => fn(tx)),
      async acquireLock() {},
      async close() {},
    });
    const seedFile = new URL('../data/seed.json', import.meta.url);
    const first = await new PostgresStore({ db: db() }).load({ seedFile });
    const services = createServices(first, { limits: { registrations: 1000 } });
    const customer = await services.customers.register({ name: 'Ana', email: 'ana@pg.test', phone: '809-555-0101', password: strongPassword() }, 'ip');
    const created = await services.vehicleRequests.create('VH-0001', { message: 'desde postgres' }, customer);
    assert.equal(created.id, 'SV-0001');
    await services.vehicleRequests.changeStatus(created.id, 'contactada', 'ana');

    const second = await new PostgresStore({ db: db() }).load({ seedFile });
    const reborn = createServices(second, {});
    const [mine] = reborn.vehicleRequests.listFor(customer.id);
    assert.equal(mine.status, 'contactada');
    assert.equal(mine.message, 'desde postgres');
    assert.equal(reborn.vehicleRequests.list().items[0].customer.email, 'ana@pg.test');
    assert.equal(second.nextId('SV'), 'SV-0002');
  });
});
