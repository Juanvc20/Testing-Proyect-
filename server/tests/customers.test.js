import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHmac } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import {
  seed, ORDER_CONTACT, createTestAdmin, createFakeClientDir, startTestServer, createClient, openEventStream,
  registerCustomer, customerData,
} from './testKit.js';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { PostgresStore } from '../src/repositories/postgresStore.js';
import { createApp, createServices } from '../src/app.js';
import { signSession, readSession, AUDIENCES, SESSION_TTL_SECONDS } from '../src/services/sessionToken.js';
import {
  validateRegistration, validateProfileUpdate, validateStaffUpdate, toCustomerView, toCustomerProfile, normalizeEmail,
} from '../src/domain/customer.js';
import { toCustomerOrderView } from '../src/domain/order.js';
import { ValidationError } from '../src/domain/errors.js';
import { MAX_FAILED_ATTEMPTS } from '../src/services/loginRateLimiter.js';
import { UNAVAILABLE_EMAIL_MESSAGE, MAX_REGISTRATIONS_PER_WINDOW, REGISTRATION_WINDOW_MS } from '../src/services/customerService.js';

const SKU = 'AC-ENG-0031'; // stock 62: aguanta todas las compras de estas pruebas
const LEGACY_ORDER_ID = seed.orders[0].id;
const GENERIC_LOGIN_ERROR = 'Credenciales incorrectas';
const MS_PER_HOUR = 3_600_000;
const strongPassword = () => `${randomBytes(9).toString('hex')}Aa1`;
const lines = (quantity = 1) => [{ sku: SKU, quantity }];
const place = (client, input = {}) => client.post('/api/orders', { delivery: 'recogida', lines: lines(), ...input });

// ---------------------------------------------------------------------------------------------
// Dominio
// ---------------------------------------------------------------------------------------------
describe('Dominio de clientes', () => {
  const valid = { name: '  María Pérez ', email: ' Maria@Correo.TEST ', phone: ' 809-555-0101 ', password: 'clave-larga-1' };

  test('el registro normaliza nombre, correo (minúsculas) y teléfono', () => {
    assert.deepEqual(validateRegistration(valid), {
      name: 'María Pérez', email: 'maria@correo.test', phone: '809-555-0101', password: 'clave-larga-1',
    });
    assert.equal(normalizeEmail('  A@B.CO '), 'a@b.co');
  });

  test('rechaza nombre, correo, teléfono y contraseña inválidos, y campos desconocidos', () => {
    const bad = [
      { ...valid, name: '' }, { ...valid, name: '   ' }, { ...valid, name: 'x'.repeat(101) }, { ...valid, name: 7 },
      { ...valid, email: '' }, { ...valid, email: 'sin-arroba' }, { ...valid, email: 'a@b' }, { ...valid, email: 'a b@c.test' },
      { ...valid, email: `${'x'.repeat(115)}@a.test` }, { ...valid, email: 'a@@b.test' },
      { ...valid, phone: '' }, { ...valid, phone: '123456' }, { ...valid, phone: '809.555.0101' }, { ...valid, phone: '1'.repeat(21) },
      { ...valid, password: 'corta' }, { ...valid, password: 'x'.repeat(257) }, { ...valid, password: 'maria@correo.test' },
      { ...valid, password: ' MARIA@correo.test ' }, { ...valid, password: undefined },
      { ...valid, role: 'dueno' }, { ...valid, active: true }, null, [], 'texto',
    ];
    for (const input of bad) {
      assert.throws(() => validateRegistration(input), (error) => error instanceof ValidationError, JSON.stringify(input));
    }
  });

  test('el correo admite hasta 120 caracteres y el nombre hasta 100', () => {
    const email = `${'x'.repeat(120 - '@a.test'.length)}@a.test`;
    assert.equal(email.length, 120);
    assert.equal(validateRegistration({ ...valid, email, name: 'n'.repeat(100) }).email, email);
  });

  test('el perfil solo admite name y phone, al menos uno', () => {
    assert.deepEqual(validateProfileUpdate({ name: ' Ana ' }), { name: 'Ana' });
    assert.deepEqual(validateProfileUpdate({ phone: '8095550100' }), { phone: '8095550100' });
    for (const input of [{}, { email: 'otro@x.test' }, { passwordHash: 'x' }, { active: false }, { name: '' }, { phone: 'abc' }, null]) {
      assert.throws(() => validateProfileUpdate(input), ValidationError, JSON.stringify(input));
    }
  });

  test('el personal solo cambia active y password; la contraseña no puede ser el correo', () => {
    assert.deepEqual(validateStaffUpdate({ active: false }, { email: 'a@b.test' }), { active: false });
    assert.deepEqual(validateStaffUpdate({ password: 'otra-clave-larga' }, { email: 'a@b.test' }), { password: 'otra-clave-larga' });
    for (const input of [{}, { name: 'x' }, { email: 'x@y.test' }, { sessionVersion: 3 }, { active: 'si' }, { password: 'corta' }, { password: 'a@b.test' }]) {
      assert.throws(() => validateStaffUpdate(input, { email: 'a@b.test' }), ValidationError, JSON.stringify(input));
    }
  });

  test('las vistas nunca incluyen passwordHash ni sessionVersion', () => {
    const record = {
      id: 'CL-0001', name: 'Ana', email: 'a@b.test', phone: '8095550100', active: true, passwordHash: 'h', sessionVersion: 3,
      createdAt: 'a', updatedAt: 'b', lastLoginAt: 'c',
    };
    assert.deepEqual(Object.keys(toCustomerView(record)).sort(), ['active', 'createdAt', 'email', 'id', 'lastLoginAt', 'name', 'phone', 'updatedAt']);
    assert.deepEqual(Object.keys(toCustomerProfile(record)).sort(), ['createdAt', 'email', 'id', 'name', 'phone']);
  });

  test('la vista segura del pedido no lleva historial, actores ni referencia de pago', () => {
    const order = {
      id: 'PD-1', date: 'd', lines: [{ sku: 'A', name: 'N', quantity: 2, unitPrice: 5, internal: 'x' }], total: 10, status: 'pagado',
      delivery: 'envio', address: 'Calle 1', notes: 'n', phone: '809', customer: 'Ana', customerId: 'CL-0001',
      history: [{ status: 'pagado', at: 'd', actor: 'vendedor.uno' }], payment: { method: 'efectivo', reference: 'REF-SECRETA', amount: 10, paidAt: 'd', actor: 'vendedor.uno' },
    };
    const view = toCustomerOrderView(order);
    assert.deepEqual(Object.keys(view).sort(), ['address', 'date', 'delivery', 'id', 'lines', 'notes', 'paid', 'status', 'total']);
    assert.deepEqual(Object.keys(view.lines[0]).sort(), ['name', 'quantity', 'sku', 'unitPrice']);
    assert.equal(view.paid, true);
    const text = JSON.stringify(view);
    for (const secret of ['REF-SECRETA', 'vendedor.uno', 'history', 'payment', 'customerId']) assert.equal(text.includes(secret), false, secret);
    assert.equal(toCustomerOrderView({ ...order, payment: null }).paid, false);
    assert.equal(toCustomerOrderView({ id: 'PD-0', date: 'd', lines: [], total: 0, customer: 'x' }).status, 'entregado', 'un pedido antiguo se ve entregado');
  });
});

// ---------------------------------------------------------------------------------------------
// Tokens con audiencia
// ---------------------------------------------------------------------------------------------
describe('Tokens con audiencia', () => {
  const NOW = Date.UTC(2026, 5, 1, 12);
  const secret = randomBytes(16).toString('hex');

  test('un token de cliente solo lo lee la audiencia de cliente y uno de administrador solo la de administrador', () => {
    const customerToken = signSession(secret, { email: 'a@b.test', uid: 'CL-0001', sv: 1, audience: AUDIENCES.CUSTOMER, now: NOW });
    const adminToken = signSession(secret, { email: 'x@y.test', role: 'dueno', now: NOW });
    assert.equal(readSession(secret, customerToken, NOW, AUDIENCES.CUSTOMER).audience, 'customer');
    assert.equal(readSession(secret, adminToken, NOW, AUDIENCES.ADMIN).audience, 'admin');
    assert.equal(readSession(secret, customerToken, NOW, AUDIENCES.ADMIN), null);
    assert.equal(readSession(secret, customerToken, NOW), null, 'por defecto se lee como administrador');
    assert.equal(readSession(secret, adminToken, NOW, AUDIENCES.CUSTOMER), null);
  });

  test('no se puede cambiar la audiencia reescribiendo el payload ni reutilizando la firma', () => {
    const customerToken = signSession(secret, { email: 'a@b.test', uid: 'CL-0001', sv: 1, audience: AUDIENCES.CUSTOMER, now: NOW });
    const [payload, signature] = customerToken.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const forged = Buffer.from(JSON.stringify({ ...claims, aud: 'admin', role: 'dueno' })).toString('base64url');
    assert.equal(readSession(secret, `${forged}.${signature}`, NOW, AUDIENCES.ADMIN), null);
    assert.equal(readSession(secret, `${forged}.${signature}`, NOW, AUDIENCES.CUSTOMER), null);
    // El mismo payload "aud: customer" firmado con la clave del administrador tampoco vale como cliente.
    const adminKeyed = signSession(secret, { email: 'a@b.test', uid: 'CL-0001', sv: 1, role: 'dueno', now: NOW });
    const [adminPayload, adminSignature] = adminKeyed.split('.');
    const relabeled = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(adminPayload, 'base64url').toString()), aud: 'customer' })).toString('base64url');
    assert.equal(readSession(secret, `${relabeled}.${adminSignature}`, NOW, AUDIENCES.CUSTOMER), null);
    assert.equal(readSession(secret, `${relabeled}.${adminSignature}`, NOW, AUDIENCES.ADMIN), null);
  });

  test('un secreto distinto invalida el token de cualquier audiencia', () => {
    const other = randomBytes(16).toString('hex');
    for (const audience of Object.values(AUDIENCES)) {
      const token = signSession(secret, { email: 'a@b.test', now: NOW, audience });
      assert.equal(readSession(other, token, NOW, audience), null, audience);
    }
  });

  test('un token del administrador anterior a la Etapa 6 (sin aud) sigue valiendo solo como administrador', () => {
    const claims = { email: 'a@b.test', exp: Math.floor(NOW / 1000) + SESSION_TTL_SECONDS, jti: 'abcdef0123456789' };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const legacy = `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
    assert.equal(readSession(secret, legacy, NOW).email, 'a@b.test');
    assert.equal(readSession(secret, legacy, NOW, AUDIENCES.CUSTOMER), null);
  });

  test('caduca a las 8 horas también para clientes y rechaza audiencias desconocidas', () => {
    const token = signSession(secret, { email: 'a@b.test', uid: 'CL-0001', sv: 1, audience: AUDIENCES.CUSTOMER, now: NOW });
    const expiry = NOW + SESSION_TTL_SECONDS * 1000;
    assert.ok(readSession(secret, token, expiry - 1000, AUDIENCES.CUSTOMER));
    assert.equal(readSession(secret, token, expiry, AUDIENCES.CUSTOMER), null);
    assert.throws(() => signSession(secret, { email: 'a', now: NOW, audience: 'otra' }));
    assert.equal(readSession(secret, token, NOW, 'otra'), null);
  });
});

// ---------------------------------------------------------------------------------------------
// HTTP: registro, login único, separación y compra
// ---------------------------------------------------------------------------------------------
describe('Cuentas de cliente por HTTP', () => {
  let admin;
  let server;
  let files;
  let now;
  let owner;
  let seller;
  const sellerCredentials = {};

  const adminSession = async (email, password) => {
    const client = createClient(server.baseUrl);
    const res = await client.post('/api/auth/login', { identifier: email, password });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.kind, 'admin');
    return client;
  };

  before(async () => {
    now = Date.UTC(2026, 11, 1, 15);
    admin = await createTestAdmin();
    files = createFakeClientDir();
    server = await startTestServer({
      admin: admin.config, clientDir: files.dir, clock: () => new Date(now), heartbeatMs: 50, limits: { registrations: 1000, orders: 1000 },
    });
    owner = await adminSession(admin.email, admin.password);
    sellerCredentials.password = strongPassword();
    assert.equal((await owner.post('/api/users', {
      username: 'vendedor.cli', displayName: 'Vendedora', role: 'vendedor', password: sellerCredentials.password,
    })).status, 201);
    seller = await adminSession('vendedor.cli', sellerCredentials.password);
  });

  after(async () => {
    await server.close();
    files.remove();
  });

  describe('registro', () => {
    test('crea la cuenta e inicia la sesión de cliente en el mismo paso, sin exponer hash ni versión', async () => {
      const client = createClient(server.baseUrl);
      const data = customerData({ email: 'Nuevo.Cliente@Prueba.TEST' });
      const res = await client.post('/api/auth/register', data);
      assert.equal(res.status, 201);
      assert.equal(res.json.kind, 'customer');
      assert.equal(res.json.redirect, '/');
      assert.deepEqual(Object.keys(res.json.profile).sort(), ['createdAt', 'email', 'id', 'name', 'phone']);
      assert.match(res.json.profile.id, /^CL-\d{4}$/);
      assert.equal(res.json.profile.email, 'nuevo.cliente@prueba.test');
      for (const secret of ['passwordHash', 'sessionVersion', 'scrypt', data.password]) assert.equal(res.text.includes(secret), false, secret);

      const customerCookie = res.setCookies;
      const issued = customerCookie.find((c) => c.startsWith('autocore_customer='));
      assert.match(issued, /^autocore_customer=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/);
      assert.ok(customerCookie.some((c) => c.startsWith('autocore_admin=;') && c.includes('Max-Age=0')), 'borra la cookie de administración');
      const me = await client.get('/api/auth/me');
      assert.deepEqual(me.json, { kind: 'customer', profile: res.json.profile });
    });

    test('la cookie lleva Secure cuando la petición llega por HTTPS', async () => {
      const res = await createClient(server.baseUrl).post('/api/auth/register', customerData(), { headers: { 'X-Forwarded-Proto': 'https' } });
      assert.equal(res.status, 201);
      assert.match(res.setCookie, /; Secure$/);
    });

    test('400 con la lista de campos si algo no es válido', async () => {
      const client = createClient(server.baseUrl);
      const res = await client.post('/api/auth/register', { name: '', email: 'malo', phone: '12', password: 'corta' });
      assert.equal(res.status, 400);
      for (const field of ['name', 'email', 'phone', 'password']) assert.ok(res.json.details.some((d) => d.startsWith(field)), field);
      assert.equal((await client.post('/api/auth/register', { ...customerData(), role: 'dueno' })).status, 400);
      assert.equal(client.cookieValue(), '', 'un registro fallido no abre sesión');
      const data = customerData();
      assert.equal((await client.post('/api/auth/register', { ...data, password: data.email })).status, 400, 'contraseña igual al correo');
    });

    test('409 con mensaje neutro si el correo ya existe (sin distinguir mayúsculas)', async () => {
      const first = await registerCustomer(server.baseUrl);
      const again = await createClient(server.baseUrl).post('/api/auth/register', { ...customerData(), email: first.data.email.toUpperCase() });
      assert.equal(again.status, 409);
      assert.equal(again.json.error, UNAVAILABLE_EMAIL_MESSAGE);
    });

    test('el correo del administrador del .env y el de un usuario del panel no se pueden registrar (mismo mensaje)', async () => {
      const fromEnv = await createClient(server.baseUrl).post('/api/auth/register', { ...customerData(), email: admin.email.toUpperCase() });
      assert.equal(fromEnv.status, 409);
      assert.equal(fromEnv.json.error, UNAVAILABLE_EMAIL_MESSAGE);

      // Un usuario guardado cuyo username tiene forma de correo (no sale de la API, pero la comprobación debe cubrirlo).
      const store = new JsonStore({ initialData: { ...seed, users: [{ id: 'US-0001', username: 'raro@panel.test', displayName: 'R', role: 'vendedor', active: true, passwordHash: 'x', sessionVersion: 1 }] } });
      const services = createServices(store, { admin: admin.config });
      await assert.rejects(services.customers.register(customerData({ email: 'Raro@Panel.test' })), { message: UNAVAILABLE_EMAIL_MESSAGE });
    });

    test('el hash de la contraseña se guarda con scrypt y nunca en claro', async () => {
      const { data, profile } = await registerCustomer(server.baseUrl);
      const stored = server.store.collection('customers').find((c) => c.id === profile.id);
      assert.match(stored.passwordHash, /^scrypt\$16384\$8\$1\$/);
      assert.equal(JSON.stringify(stored).includes(data.password), false);
      assert.equal(stored.sessionVersion, 1);
      assert.equal(stored.active, true);
    });
  });

  describe('inicio de sesión único', () => {
    test('un cliente entra con su correo (mayúsculas indiferentes) y va a la tienda', async () => {
      const { data, profile } = await registerCustomer(server.baseUrl);
      const client = createClient(server.baseUrl);
      const res = await client.post('/api/auth/login', { identifier: `  ${data.email.toUpperCase()} `, password: data.password });
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { kind: 'customer', redirect: '/', profile });
      assert.ok(client.cookie('autocore_customer'));
      assert.equal(client.cookie('autocore_admin'), null);
      const stored = server.store.collection('customers').find((c) => c.id === profile.id);
      assert.ok(stored.lastLoginAt);
    });

    test('el Dueño del .env y los usuarios guardados entran por el mismo endpoint y van al panel', async () => {
      const ownerClient = createClient(server.baseUrl);
      const res = await ownerClient.post('/api/auth/login', { identifier: admin.email.toUpperCase(), password: admin.password });
      assert.equal(res.status, 200);
      assert.equal(res.json.kind, 'admin');
      assert.equal(res.json.redirect, '/admin/');
      assert.equal(res.json.profile.role, 'dueno');
      assert.match(res.setCookie, /^autocore_admin=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/);
      assert.equal(ownerClient.cookie('autocore_customer'), null);

      const sellerClient = createClient(server.baseUrl);
      const sellerLogin = await sellerClient.post('/api/auth/login', { identifier: 'Vendedor.Cli', password: sellerCredentials.password });
      assert.equal(sellerLogin.json.kind, 'admin');
      assert.equal(sellerLogin.json.profile.role, 'vendedor');
      assert.deepEqual((await sellerClient.get('/api/auth/me')).json, { kind: 'admin', profile: sellerLogin.json.profile });
      assert.equal((await sellerClient.get('/api/admin/me')).status, 200);
    });

    test('mismo error genérico si el usuario no existe, la contraseña es otra o la cuenta está inactiva', async () => {
      const { data, profile } = await registerCustomer(server.baseUrl);
      const anonymous = createClient(server.baseUrl);
      const attempts = [
        { identifier: 'nadie@prueba.test', password: strongPassword() },
        { identifier: data.email, password: strongPassword() },
        { identifier: admin.email, password: strongPassword() },
      ];
      for (const attempt of attempts) {
        const res = await anonymous.post('/api/auth/login', attempt);
        assert.equal(res.status, 401, attempt.identifier);
        assert.equal(res.json.error, GENERIC_LOGIN_ERROR);
      }
      await owner.patch(`/api/customers/${profile.id}`, { active: false });
      const inactive = await anonymous.post('/api/auth/login', { identifier: data.email, password: data.password });
      assert.equal(inactive.status, 401);
      assert.equal(inactive.json.error, GENERIC_LOGIN_ERROR);
      assert.equal(anonymous.cookieValue(), '');
      // Un acierto reinicia el contador de fallos de la IP para no bloquear al resto de las pruebas.
      assert.equal((await anonymous.post('/api/auth/login', { identifier: admin.email, password: admin.password })).status, 200);
    });

    test('exige identificador y contraseña como texto (400)', async () => {
      const client = createClient(server.baseUrl);
      for (const body of [{}, { identifier: 'a' }, { password: 'a' }, { identifier: 7, password: 'x' }, { identifier: 'a', password: '' }, { email: 'a@b.test', password: 'x' }]) {
        assert.equal((await client.post('/api/auth/login', body)).status, 400, JSON.stringify(body));
      }
    });

    test('al entrar como un tipo se borra la cookie del otro y se revoca esa otra sesión', async () => {
      const { client, data } = await registerCustomer(server.baseUrl);
      const customerToken = client.cookie('autocore_customer');
      const asAdmin = await client.post('/api/auth/login', { identifier: admin.email, password: admin.password });
      assert.equal(asAdmin.json.kind, 'admin');
      assert.equal(client.cookie('autocore_customer'), null, 'la cookie de cliente se borra');
      assert.ok(client.cookie('autocore_admin'));
      const stale = createClient(server.baseUrl);
      stale.setRawCookie('autocore_customer', customerToken);
      assert.equal((await stale.get('/api/my/profile')).status, 401, 'la sesión de cliente anterior quedó revocada');

      const adminToken = client.cookie('autocore_admin');
      const backToCustomer = await client.post('/api/auth/login', { identifier: data.email, password: data.password });
      assert.equal(backToCustomer.json.kind, 'customer');
      assert.equal(client.cookie('autocore_admin'), null);
      const staleAdmin = createClient(server.baseUrl);
      staleAdmin.setRawCookie('autocore_admin', adminToken);
      assert.equal((await staleAdmin.get('/api/admin/me')).status, 401, 'la sesión de administración anterior quedó revocada');
    });

    test('/api/auth/me: 401 sin sesión; /api/auth/logout borra ambas cookies y revoca los tokens', async () => {
      assert.equal((await createClient(server.baseUrl).get('/api/auth/me')).status, 401);
      const { client } = await registerCustomer(server.baseUrl);
      const copy = client.cookie('autocore_customer');
      const out = await client.post('/api/auth/logout');
      assert.equal(out.status, 204);
      assert.ok(out.setCookies.some((c) => c.startsWith('autocore_customer=;') && c.includes('Max-Age=0')));
      assert.ok(out.setCookies.some((c) => c.startsWith('autocore_admin=;') && c.includes('Max-Age=0')));
      assert.equal((await client.get('/api/auth/me')).status, 401);
      const replay = createClient(server.baseUrl);
      replay.setRawCookie('autocore_customer', copy);
      assert.equal((await replay.get('/api/auth/me')).status, 401, 'el token copiado ya no vale');
      assert.equal((await createClient(server.baseUrl).post('/api/auth/logout')).status, 204, 'idempotente');

      const adminCopy = owner.cookie('autocore_admin');
      const adminOut = await adminSession(admin.email, admin.password);
      const adminToken = adminOut.cookie('autocore_admin');
      assert.equal((await adminOut.post('/api/auth/logout')).status, 204);
      const adminReplay = createClient(server.baseUrl);
      adminReplay.setRawCookie('autocore_admin', adminToken);
      assert.equal((await adminReplay.get('/api/admin/me')).status, 401);
      assert.ok(adminCopy, 'la sesión compartida del Dueño sigue intacta');
      assert.equal((await owner.get('/api/admin/me')).status, 200);
    });

    test('los endpoints antiguos /api/admin/* siguen igual y no aceptan clientes', async () => {
      const { data } = await registerCustomer(server.baseUrl);
      const legacy = createClient(server.baseUrl);
      const denied = await legacy.post('/api/admin/login', { email: data.email, password: data.password });
      assert.equal(denied.status, 401);
      assert.equal(denied.json.error, GENERIC_LOGIN_ERROR);
      const ok = await legacy.post('/api/admin/login', { email: admin.email, password: admin.password });
      assert.equal(ok.status, 200);
      assert.equal(ok.json.role, 'dueno');
      assert.equal((await legacy.get('/api/admin/me')).status, 200);
      assert.equal((await legacy.post('/api/admin/logout')).status, 204);
      assert.equal((await legacy.get('/api/admin/me')).status, 401);
    });

    test('la sesión de cliente caduca a las 8 horas', async () => {
      const { client } = await registerCustomer(server.baseUrl);
      assert.equal((await client.get('/api/my/profile')).status, 200);
      now += SESSION_TTL_SECONDS * 1000 + 1000;
      try {
        assert.equal((await client.get('/api/my/profile')).status, 401);
      } finally {
        now -= SESSION_TTL_SECONDS * 1000 + 1000;
      }
    });
  });

  describe('separación de privilegios (escalada)', () => {
    const ADMIN_ROUTES = [
      ['GET', '/api/admin/me'], ['POST', '/api/admin/password', {}], ['GET', '/api/orders'], ['GET', `/api/orders/${LEGACY_ORDER_ID}`],
      ['POST', `/api/orders/${LEGACY_ORDER_ID}/payment`, { method: 'efectivo' }], ['PATCH', `/api/orders/${LEGACY_ORDER_ID}/status`, { status: 'cancelado' }],
      ['GET', '/api/movements'], ['GET', '/api/inventory/summary'], ['GET', '/api/users'], ['POST', '/api/users', {}],
      ['PATCH', '/api/users/US-0001', { active: false }], ['GET', '/api/customers'], ['PATCH', '/api/customers/CL-0001', { active: false }],
      ['POST', '/api/parts', {}], ['PATCH', `/api/parts/${SKU}/price`, { price: 1 }], ['POST', `/api/parts/${SKU}/stock`, { delta: 1, reason: 'entrada' }],
      ['GET', '/api/complaints'], ['GET', '/api/requisition/today'], ['POST', '/api/used-vehicles', {}],
    ];
    const call = (client, [method, url, body]) => ({
      GET: () => client.get(url), POST: () => client.post(url, body), PATCH: () => client.patch(url, body),
    })[method]();

    test('un cliente con su cookie no entra en ninguna ruta de administración (401)', async () => {
      const { client } = await registerCustomer(server.baseUrl);
      for (const route of ADMIN_ROUTES) {
        const res = await call(client, route);
        assert.ok([401, 403].includes(res.status), `${route[0]} ${route[1]} → ${res.status}`);
        assert.equal(res.status, 401, `${route[0]} ${route[1]}`);
      }
    });

    test('la cookie de cliente copiada con el nombre de la de administración tampoco vale', async () => {
      const { client } = await registerCustomer(server.baseUrl);
      const renamed = createClient(server.baseUrl);
      renamed.setRawCookie('autocore_admin', client.cookie('autocore_customer'));
      for (const route of ADMIN_ROUTES) assert.equal((await call(renamed, route)).status, 401, `${route[0]} ${route[1]}`);
      assert.equal((await renamed.get('/api/auth/me')).status, 401);
    });

    test('el token de cliente puesto en las dos cookies sigue sin dar acceso de administración', async () => {
      const { client } = await registerCustomer(server.baseUrl);
      const token = client.cookie('autocore_customer');
      const both = createClient(server.baseUrl);
      both.setRawCookie('autocore_admin', token);
      both.setRawCookie('autocore_customer', token);
      for (const route of ADMIN_ROUTES) assert.equal((await call(both, route)).status, 401, `${route[0]} ${route[1]}`);
      assert.equal((await both.get('/api/my/profile')).status, 200, 'sí sigue siendo una sesión de cliente');
    });

    test('un token de administración en la cookie de cliente no da cuenta de cliente (ni compra)', async () => {
      const swapped = createClient(server.baseUrl);
      swapped.setRawCookie('autocore_customer', owner.cookie('autocore_admin'));
      for (const url of ['/api/my/profile', '/api/my/orders']) assert.equal((await swapped.get(url)).status, 401, url);
      assert.equal((await place(swapped)).status, 401);
      assert.equal((await swapped.get('/api/admin/me')).status, 401, 'y tampoco es sesión de administración con ese nombre');
    });

    test('un token firmado con el secreto pero con la identidad cruzada no sirve (uid de cliente en audiencia admin y viceversa)', async () => {
      const { profile } = await registerCustomer(server.baseUrl);
      const secret = admin.config.sessionSecret;
      const stored = server.store.collection('customers').find((c) => c.id === profile.id);
      const forgedAsAdmin = signSession(secret, { email: profile.email, uid: profile.id, sv: stored.sessionVersion, role: 'dueno', now });
      const forgedAsCustomerWithRole = signSession(secret, { email: admin.email, role: 'dueno', audience: AUDIENCES.CUSTOMER, now });
      const forgedAsCustomerUid = signSession(secret, { email: 'x@y.test', uid: 'US-0001', sv: 1, audience: AUDIENCES.CUSTOMER, now });
      const probe = createClient(server.baseUrl);
      probe.setRawCookie('autocore_admin', forgedAsAdmin);
      assert.equal((await probe.get('/api/admin/me')).status, 401, 'uid de cliente con audiencia admin');
      assert.equal((await probe.get('/api/users')).status, 401);
      const probe2 = createClient(server.baseUrl);
      probe2.setRawCookie('autocore_admin', forgedAsCustomerWithRole);
      probe2.setRawCookie('autocore_customer', forgedAsCustomerWithRole);
      assert.equal((await probe2.get('/api/admin/me')).status, 401);
      assert.equal((await probe2.get('/api/my/profile')).status, 401, 'cliente inexistente');
      const probe3 = createClient(server.baseUrl);
      probe3.setRawCookie('autocore_customer', forgedAsCustomerUid);
      assert.equal((await probe3.get('/api/my/profile')).status, 401, 'uid de un usuario del panel');
    });

    test('un secreto distinto no abre sesiones de ningún tipo', async () => {
      const { profile } = await registerCustomer(server.baseUrl);
      const other = randomBytes(16).toString('hex');
      const probe = createClient(server.baseUrl);
      probe.setRawCookie('autocore_customer', signSession(other, { email: profile.email, uid: profile.id, sv: 1, audience: AUDIENCES.CUSTOMER, now }));
      probe.setRawCookie('autocore_admin', signSession(other, { email: admin.email, role: 'dueno', now }));
      assert.equal((await probe.get('/api/my/profile')).status, 401);
      assert.equal((await probe.get('/api/admin/me')).status, 401);
    });

    test('la administración no usa rutas de cliente: 403 (con cuenta de cliente sería 200)', async () => {
      for (const client of [owner, seller]) {
        for (const [method, url, body] of [['GET', '/api/my/profile'], ['GET', '/api/my/orders'], ['GET', '/api/my/orders/PD-1'], ['PATCH', '/api/my/profile', { name: 'x' }], ['POST', '/api/my/password', {}]]) {
          const res = await ({ GET: () => client.get(url), PATCH: () => client.patch(url, body), POST: () => client.post(url, body) })[method]();
          assert.equal(res.status, 403, `${method} ${url}`);
        }
      }
    });

    test('con las dos cookies a la vez cada ruta usa la sesión que le corresponde', async () => {
      const { client: customerClient, profile } = await registerCustomer(server.baseUrl);
      const both = createClient(server.baseUrl);
      both.setRawCookie('autocore_customer', customerClient.cookie('autocore_customer'));
      both.setRawCookie('autocore_admin', owner.cookie('autocore_admin'));
      assert.equal((await both.get('/api/users')).status, 200);
      assert.equal((await both.get('/api/my/profile')).json.id, profile.id);
      assert.equal((await place(both)).status, 201, 'compra como el cliente, no como administración');
      assert.equal((await both.get('/api/auth/me')).json.kind, 'admin');
    });

    test('la página del panel no se sirve a un cliente: redirige a /login.html', async () => {
      const { client } = await registerCustomer(server.baseUrl);
      for (const url of ['/admin/', '/admin/index.html']) {
        const res = await client.get(url, { redirect: 'manual' });
        assert.equal(res.status, 302, url);
        assert.equal(res.headers.get('location'), '/login.html', url);
      }
    });

    test('desactivar o restablecer la contraseña corta la sesión del cliente en la siguiente petición', async () => {
      const first = await registerCustomer(server.baseUrl);
      assert.equal((await owner.patch(`/api/customers/${first.profile.id}`, { active: false })).status, 200);
      assert.equal((await first.client.get('/api/my/profile')).status, 401);
      assert.equal((await place(first.client)).status, 401);
      assert.equal((await owner.patch(`/api/customers/${first.profile.id}`, { active: true })).status, 200);
      assert.equal((await first.client.get('/api/my/profile')).status, 401, 'reactivar no resucita la sesión cortada');
      const back = await createClient(server.baseUrl).post('/api/auth/login', { identifier: first.data.email, password: first.data.password });
      assert.equal(back.status, 200);

      const second = await registerCustomer(server.baseUrl);
      const newPassword = strongPassword();
      assert.equal((await owner.patch(`/api/customers/${second.profile.id}`, { password: newPassword })).status, 200);
      assert.equal((await second.client.get('/api/my/profile')).status, 401);
      const oldLogin = await createClient(server.baseUrl).post('/api/auth/login', { identifier: second.data.email, password: second.data.password });
      assert.equal(oldLogin.status, 401);
      const newLogin = await createClient(server.baseUrl).post('/api/auth/login', { identifier: second.data.email, password: newPassword });
      assert.equal(newLogin.status, 200);
    });
  });

  describe('compra con sesión de cliente', () => {
    test('sin sesión 401; con sesión de administración 403; con cuenta 201 y solo { id, status, total }', async () => {
      assert.equal((await place(createClient(server.baseUrl))).status, 401);
      const asOwner = await place(owner);
      assert.equal(asOwner.status, 403);
      assert.match(asOwner.json.error, /cliente/);
      assert.equal((await place(seller)).status, 403);

      const { client } = await registerCustomer(server.baseUrl);
      const res = await place(client);
      assert.equal(res.status, 201);
      assert.deepEqual(Object.keys(res.json).sort(), ['id', 'status', 'total']);
      assert.equal(res.json.status, 'pendiente');
    });

    test('el pedido queda ligado a la cuenta y nombre y teléfono salen de ella (los del cuerpo se ignoran)', async () => {
      const { client, profile } = await registerCustomer(server.baseUrl, { name: 'Zoila Cuenta', phone: '849 555 0199' });
      const res = await place(client, { customer: 'Otro Nombre', phone: '000-000-0000', delivery: 'envio', address: 'Calle 5', notes: 'tocar', customerId: 'CL-9999' });
      assert.equal(res.status, 201);
      const stored = (await owner.get(`/api/orders/${res.json.id}`)).json;
      assert.equal(stored.customerId, profile.id);
      assert.equal(stored.customer, 'Zoila Cuenta');
      assert.equal(stored.phone, '849 555 0199');
      assert.deepEqual([stored.delivery, stored.address, stored.notes], ['envio', 'Calle 5', 'tocar']);
      assert.equal(stored.history[0].actor, 'cliente');
    });

    test('mantiene validaciones y límites: sin teléfono en el cuerpo es válido; entrega, dirección, 30 líneas y 50 unidades siguen exigidos', async () => {
      const { client } = await registerCustomer(server.baseUrl);
      assert.equal((await client.post('/api/orders', { lines: lines() })).status, 400, 'falta la entrega');
      assert.equal((await place(client, { delivery: 'envio' })).status, 400, 'falta la dirección');
      assert.equal((await place(client, { lines: lines(51) })).status, 400);
      assert.equal((await place(client, { lines: Array.from({ length: 31 }, (_, i) => ({ sku: `X-${i}`, quantity: 1 })) })).status, 400);
      assert.equal((await place(client, { lines: [] })).status, 400);
    });

    test('baja el stock y deja el movimiento de venta; los pedidos anteriores sin customerId siguen válidos', async () => {
      const before = (await owner.get(`/api/parts/${SKU}`)).json.stock;
      const { client } = await registerCustomer(server.baseUrl);
      assert.equal((await place(client, { lines: lines(2) })).status, 201);
      assert.equal((await owner.get(`/api/parts/${SKU}`)).json.stock, before - 2);
      const legacy = (await owner.get(`/api/orders/${LEGACY_ORDER_ID}`)).json;
      assert.equal(legacy.status, 'entregado');
      assert.equal('customerId' in legacy, false);
      assert.ok((await owner.get('/api/orders')).json.some((order) => order.id === LEGACY_ORDER_ID));
    });
  });

  describe('«mis pedidos»', () => {
    test('cada cliente ve solo los suyos; el ajeno da 404 igual que uno inexistente', async () => {
      const a = await registerCustomer(server.baseUrl);
      const b = await registerCustomer(server.baseUrl);
      const orderA = (await place(a.client, { notes: 'del cliente A' })).json;
      const orderB = (await place(b.client)).json;

      const listA = (await a.client.get('/api/my/orders')).json;
      const listB = (await b.client.get('/api/my/orders')).json;
      assert.deepEqual(listA.map((o) => o.id), [orderA.id]);
      assert.deepEqual(listB.map((o) => o.id), [orderB.id]);
      assert.equal(JSON.stringify(listB).includes('del cliente A'), false);

      const foreign = await b.client.get(`/api/my/orders/${orderA.id}`);
      const missing = await b.client.get('/api/my/orders/PD-99999');
      assert.equal(foreign.status, 404);
      assert.equal(missing.status, 404);
      assert.equal(foreign.json.error.replace(orderA.id, 'X'), missing.json.error.replace('PD-99999', 'X'), 'mismo mensaje: no delata que existe');
      assert.equal((await b.client.get(`/api/my/orders/${orderA.id.toLowerCase()}`)).status, 404);
      assert.equal((await a.client.get(`/api/my/orders/${orderA.id}`)).status, 200);
      assert.equal((await a.client.get(`/api/my/orders/${orderA.id.toLowerCase()}`)).status, 200);
      assert.equal((await a.client.get(`/api/my/orders/${LEGACY_ORDER_ID}`)).status, 404, 'los pedidos sin cuenta no son de nadie');
      assert.deepEqual((await createClient(server.baseUrl).get('/api/my/orders')).status, 401);
    });

    test('la vista es segura: sin historial, actores ni referencias de pago, y refleja pago y estado', async () => {
      const { client } = await registerCustomer(server.baseUrl);
      const { id } = (await place(client, { delivery: 'envio', address: 'Av. 1', notes: 'nota' })).json;
      const shape = ['address', 'date', 'delivery', 'id', 'lines', 'notes', 'paid', 'status', 'total'];
      const pending = (await client.get(`/api/my/orders/${id}`)).json;
      assert.deepEqual(Object.keys(pending).sort(), shape);
      assert.equal(pending.paid, false);
      assert.equal(pending.address, 'Av. 1');

      await owner.post(`/api/orders/${id}/payment`, { method: 'transferencia', reference: 'REF-INTERNA-77' });
      await seller.patch(`/api/orders/${id}/status`, { status: 'enviado' });
      const paid = await client.get(`/api/my/orders/${id}`);
      assert.equal(paid.json.paid, true);
      assert.equal(paid.json.status, 'enviado');
      for (const secret of ['REF-INTERNA-77', 'vendedor.cli', admin.email, 'history', 'actor', 'payment', 'transferencia', 'customerId']) {
        assert.equal(paid.text.includes(secret), false, secret);
      }
      assert.equal((await client.get('/api/my/orders')).text.includes('REF-INTERNA-77'), false);
    });
  });

  describe('perfil y contraseña', () => {
    test('GET y PATCH del perfil: solo nombre y teléfono; el correo no cambia', async () => {
      const { client, profile } = await registerCustomer(server.baseUrl);
      assert.deepEqual((await client.get('/api/my/profile')).json, profile);
      const updated = await client.patch('/api/my/profile', { name: ' Nombre Nuevo ', phone: '+1 (809) 555-0123' });
      assert.equal(updated.status, 200);
      assert.deepEqual([updated.json.name, updated.json.phone, updated.json.email], ['Nombre Nuevo', '+1 (809) 555-0123', profile.email]);
      for (const body of [{}, { email: 'otro@x.test' }, { name: '' }, { phone: 'abc' }, { active: false }, { passwordHash: 'x' }]) {
        assert.equal((await client.patch('/api/my/profile', body)).status, 400, JSON.stringify(body));
      }
      assert.equal((await client.get('/api/my/profile')).json.name, 'Nombre Nuevo');
      // Los pedidos ya hechos conservan el nombre y teléfono de cuando se compró.
      const order = (await place(client)).json;
      await client.patch('/api/my/profile', { name: 'Otro Más' });
      assert.equal((await owner.get(`/api/orders/${order.id}`)).json.customer, 'Nombre Nuevo');
    });

    test('cambiar la contraseña: 204, cookie nueva, la sesión actual sigue y las demás se cierran', async () => {
      const { client, data } = await registerCustomer(server.baseUrl);
      const other = createClient(server.baseUrl);
      await other.post('/api/auth/login', { identifier: data.email, password: data.password });
      const newPassword = strongPassword();
      const res = await client.post('/api/my/password', { currentPassword: data.password, newPassword });
      assert.equal(res.status, 204);
      assert.match(res.setCookie, /^autocore_customer=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/);
      assert.equal((await client.get('/api/my/profile')).status, 200, 'la sesión actual sigue viva');
      assert.equal((await other.get('/api/my/profile')).status, 401, 'las demás se cerraron');
      assert.equal((await createClient(server.baseUrl).post('/api/auth/login', { identifier: data.email, password: data.password })).status, 401);
      assert.equal((await createClient(server.baseUrl).post('/api/auth/login', { identifier: data.email, password: newPassword })).status, 200);
    });

    test('contraseña actual incorrecta → 400; nueva igual a la actual, corta o igual al correo → 400', async () => {
      const { client, data } = await registerCustomer(server.baseUrl);
      const wrong = await client.post('/api/my/password', { currentPassword: strongPassword(), newPassword: strongPassword() });
      assert.equal(wrong.status, 400);
      assert.ok(wrong.json.details.some((d) => d.includes('actual')));
      for (const newPassword of [data.password, 'corta', data.email]) {
        assert.equal((await client.post('/api/my/password', { currentPassword: data.password, newPassword })).status, 400, newPassword);
      }
      assert.equal((await client.post('/api/my/password', { currentPassword: data.password })).status, 400);
      assert.equal((await client.get('/api/my/profile')).status, 200);
    });

    test('5 fallos con la contraseña actual → 429 con Retry-After, y la correcta también queda bloqueada', async () => {
      const { client, data } = await registerCustomer(server.baseUrl);
      let last;
      for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
        last = await client.post('/api/my/password', { currentPassword: strongPassword(), newPassword: strongPassword() });
        assert.equal(last.status, 400);
      }
      const blocked = await client.post('/api/my/password', { currentPassword: data.password, newPassword: strongPassword() });
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    });
  });

  describe('panel: clientes', () => {
    test('el Dueño y el vendedor ven la lista (con contacto, sin hash); busca por nombre, correo y teléfono', async () => {
      const { profile } = await registerCustomer(server.baseUrl, { name: 'Ximena Buscada', phone: '829 555 4321' });
      for (const client of [owner, seller]) {
        const res = await client.get('/api/customers');
        assert.equal(res.status, 200);
        assert.equal(res.json.total, res.json.items.length);
        const found = res.json.items.find((c) => c.id === profile.id);
        assert.deepEqual(Object.keys(found).sort(), ['active', 'createdAt', 'email', 'id', 'lastLoginAt', 'name', 'phone', 'updatedAt']);
        for (const secret of ['passwordHash', 'sessionVersion', 'scrypt']) assert.equal(res.text.includes(secret), false, secret);
        for (const q of ['ximena', profile.email.slice(0, 12).toUpperCase(), '5554321', '829 555']) {
          assert.ok((await client.get(`/api/customers?q=${encodeURIComponent(q)}`)).json.items.some((c) => c.id === profile.id), q);
        }
        assert.equal((await client.get('/api/customers?q=nadie-se-llama-asi')).json.total, 0);
      }
    });

    test('solo el Dueño cambia cuentas: el vendedor, 403; un cliente o anónimo, 401; id desconocido, 404; cuerpo inválido, 400', async () => {
      const { client, profile } = await registerCustomer(server.baseUrl);
      assert.equal((await seller.patch(`/api/customers/${profile.id}`, { active: false })).status, 403);
      assert.equal((await client.patch(`/api/customers/${profile.id}`, { active: false })).status, 401);
      assert.equal((await client.get('/api/customers')).status, 401);
      assert.equal((await createClient(server.baseUrl).get('/api/customers')).status, 401);
      assert.equal((await owner.patch('/api/customers/CL-9999', { active: false })).status, 404);
      for (const body of [{}, { name: 'x' }, { email: 'a@b.test' }, { active: 'no' }, { password: 'corta' }, { sessionVersion: 9 }]) {
        assert.equal((await owner.patch(`/api/customers/${profile.id}`, body)).status, 400, JSON.stringify(body));
      }
      assert.equal((await client.get('/api/my/profile')).status, 200, 'los intentos fallidos no tocan la sesión');
      const res = await owner.patch(`/api/customers/${profile.id}`, { active: false });
      assert.equal(res.status, 200);
      assert.equal(res.json.active, false);
      assert.equal(res.text.includes('passwordHash'), false);
    });

    test('un pedido del cliente trae customerId para que el panel muestre su cuenta', async () => {
      const { client, profile } = await registerCustomer(server.baseUrl);
      const { id } = (await place(client)).json;
      for (const staff of [owner, seller]) {
        assert.equal((await staff.get(`/api/orders/${id}`)).json.customerId, profile.id);
        assert.equal((await staff.get('/api/orders')).json.find((order) => order.id === id).customerId, profile.id);
      }
    });
  });

  describe('en vivo (SSE)', () => {
    test('un cliente recibe el flujo público (stock sin delta ni motivo, sin pedidos); la administración, el completo', async () => {
      const { client } = await registerCustomer(server.baseUrl);
      const customerStream = await openEventStream(server.baseUrl, { cookie: client.cookieValue() });
      const adminStream = await openEventStream(server.baseUrl, { cookie: owner.cookieValue() });
      try {
        await customerStream.waitFor('retry: 3000');
        await adminStream.waitFor('retry: 3000');
        const buyer = await registerCustomer(server.baseUrl);
        assert.equal((await place(buyer.client)).status, 201);
        await adminStream.waitFor('event: order.changed');
        const adminText = await adminStream.waitFor('"reason":"venta"');
        assert.ok(adminText.includes('"delta":-1'));
        const customerText = await customerStream.waitFor('event: stock.changed');
        assert.equal(customerText.includes('order.changed'), false, 'el cliente no recibe pedidos');
        assert.equal(customerText.includes('"delta"'), false);
        assert.equal(customerText.includes('"reason"'), false);
      } finally {
        customerStream.close();
        adminStream.close();
      }
    });

    test('una cookie de cliente copiada como cookie de administración sigue recibiendo el flujo público', async () => {
      const { client } = await registerCustomer(server.baseUrl);
      const stream = await openEventStream(server.baseUrl, { cookie: `autocore_admin=${client.cookie('autocore_customer')}` });
      try {
        await stream.waitFor('retry: 3000');
        const buyer = await registerCustomer(server.baseUrl);
        await place(buyer.client);
        const received = await stream.waitFor('event: stock.changed');
        assert.equal(received.includes('order.changed'), false);
        assert.equal(received.includes('"delta"'), false);
      } finally {
        stream.close();
      }
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Límites de registro y de inicio de sesión (reloj inyectado)
// ---------------------------------------------------------------------------------------------
describe('Límites por IP', () => {
  test('registro: 5 por hora por IP, el 6.º responde 429 con Retry-After y se libera pasada la hora', async () => {
    let now = Date.UTC(2026, 11, 1, 10);
    const admin = await createTestAdmin();
    const server = await startTestServer({ admin: admin.config, clock: () => new Date(now), limits: {} });
    try {
      assert.equal(MAX_REGISTRATIONS_PER_WINDOW, 5);
      const client = createClient(server.baseUrl);
      for (let i = 0; i < MAX_REGISTRATIONS_PER_WINDOW; i += 1) {
        assert.equal((await client.post('/api/auth/register', customerData())).status, 201, `registro ${i + 1}`);
      }
      const blocked = await createClient(server.baseUrl).post('/api/auth/register', customerData());
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get('retry-after')) > 0);
      assert.ok(Number(blocked.headers.get('retry-after')) <= REGISTRATION_WINDOW_MS / 1000);
      now += MS_PER_HOUR + 1000;
      assert.equal((await createClient(server.baseUrl).post('/api/auth/register', customerData())).status, 201);
    } finally {
      await server.close();
    }
  });

  test('registro: los cuerpos inválidos no gastan cupo, pero un correo repetido sí (no sirve para sondear correos)', async () => {
    const now = Date.UTC(2026, 11, 1, 10);
    const admin = await createTestAdmin();
    const server = await startTestServer({ admin: admin.config, clock: () => new Date(now), limits: {} });
    try {
      const client = createClient(server.baseUrl);
      for (let i = 0; i < 10; i += 1) assert.equal((await client.post('/api/auth/register', { name: 'x' })).status, 400);
      const first = customerData();
      assert.equal((await client.post('/api/auth/register', first)).status, 201);
      for (let i = 0; i < 4; i += 1) assert.equal((await client.post('/api/auth/register', { ...customerData(), email: first.email })).status, 409);
      assert.equal((await client.post('/api/auth/register', customerData())).status, 429);
    } finally {
      await server.close();
    }
  });

  test('la compra mantiene el límite de 10 pedidos por hora por IP (429 con Retry-After)', async () => {
    let now = Date.UTC(2026, 11, 1, 10);
    const admin = await createTestAdmin();
    const server = await startTestServer({ admin: admin.config, clock: () => new Date(now) });
    try {
      const { client } = await registerCustomer(server.baseUrl);
      let last;
      for (let i = 0; i < 11; i += 1) {
        last = await place(client, { lines: [{ sku: 'AC-ENG-0031', quantity: 1 }] });
        if (last.status !== 201) break;
      }
      assert.equal(last.status, 429);
      assert.ok(Number(last.headers.get('retry-after')) > 0);
      const another = await registerCustomer(server.baseUrl);
      assert.equal((await place(another.client, { lines: [{ sku: 'AC-ENG-0031', quantity: 1 }] })).status, 429, 'el cupo es por IP, no por cuenta');
      now += MS_PER_HOUR + 1000;
      assert.equal((await place(client, { lines: [{ sku: 'AC-ENG-0031', quantity: 1 }] })).status, 201);
    } finally {
      await server.close();
    }
  });

  test('inicio de sesión único: 5 fallos desde una IP bloquean el siguiente intento (429), incluso con la contraseña correcta', async () => {
    let now = Date.UTC(2026, 11, 1, 10);
    const admin = await createTestAdmin();
    const server = await startTestServer({ admin: admin.config, clock: () => new Date(now) });
    try {
      const { data } = await registerCustomer(server.baseUrl);
      const client = createClient(server.baseUrl);
      for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
        const res = await client.post('/api/auth/login', { identifier: data.email, password: strongPassword() });
        assert.equal(res.status, 401);
      }
      const blocked = await client.post('/api/auth/login', { identifier: data.email, password: data.password });
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get('retry-after')) > 0);
      const adminBlocked = await client.post('/api/auth/login', { identifier: admin.email, password: admin.password });
      assert.equal(adminBlocked.status, 429, 'el límite es de la IP, para cualquier tipo de cuenta');
      now += 16 * 60 * 1000;
      assert.equal((await client.post('/api/auth/login', { identifier: data.email, password: data.password })).status, 200);
    } finally {
      await server.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Almacenes
// ---------------------------------------------------------------------------------------------
describe('Colección customers en los almacenes', () => {
  const SEED_FILE = fileURLToPath(new URL('../data/seed.json', import.meta.url));

  test('un db.json anterior a la Etapa 6 (sin customers) arranca con la colección vacía y la persiste', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ac-customers-'));
    try {
      const file = path.join(dir, 'db.json');
      const { customers: _omitted, ...legacy } = { ...seed, customers: [] };
      writeFileSync(file, JSON.stringify(legacy));
      const store = await new JsonStore({ filePath: file }).load({ seedFile: SEED_FILE });
      assert.deepEqual(store.collection('customers'), []);
      const admin = await createTestAdmin();
      const services = createServices(store, { admin: admin.config });
      const created = await services.customers.register(customerData());
      assert.equal(created.id, 'CL-0001');
      const reopened = await new JsonStore({ filePath: file }).load({});
      assert.equal(reopened.collection('customers').length, 1);
      assert.equal(reopened.collection('parts').length, seed.parts.length, 'lo demás no se toca');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const pgliteDatabase = (shared = new PGlite()) => ({
    shared,
    query: (text, params) => shared.query(text, params),
    transaction: (fn) => shared.transaction((tx) => fn(tx)),
    async acquireLock(key) {
      const { rows } = await shared.query('SELECT pg_try_advisory_lock($1) AS locked', [key]);
      if (!rows[0].locked) throw new Error('cerrojo ocupado');
    },
    async close() {},
  });
  const openPg = async (shared) => {
    const db = pgliteDatabase(shared);
    return { db, store: await new PostgresStore({ db }).load({ seedFile: SEED_FILE }) };
  };

  test('PostgresStore: una base sin la colección customers arranca con ella vacía y la marca como inicializada', async () => {
    const first = await openPg();
    await first.db.query('UPDATE meta SET value = $1::jsonb WHERE name = $2', [
      JSON.stringify(['parts', 'orders', 'complaints', 'requests', 'movements', 'usedVehicles', 'users']), 'collections',
    ]);
    const second = await openPg(first.db.shared);
    assert.deepEqual(second.store.collection('customers'), []);
    const { rows } = await second.db.query('SELECT value FROM meta WHERE name = $1', ['collections']);
    assert.ok(rows[0].value.includes('customers'));
    assert.equal(second.store.collection('parts').length, seed.parts.length);
    assert.equal(second.store.collection('users').length, 0);
  });

  test('PostgresStore: registro, login único, compra, «mis pedidos» y desactivación funcionan y sobreviven a un reinicio', async () => {
    const first = await openPg();
    const admin = await createTestAdmin();
    const seedPart = seed.parts.find((part) => part.stock >= 2);
    const customer = customerData({ name: 'Cliente PG' });

    const serve = async (store) => {
      const app = createApp({ store, clientDir: tmpdir(), admin: admin.config, limits: { registrations: 100 } });
      const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
      return { baseUrl: `http://127.0.0.1:${server.address().port}`, stop: () => { server.closeAllConnections(); server.close(); } };
    };

    const one = await serve(first.store);
    let orderId;
    try {
      const client = createClient(one.baseUrl);
      assert.equal((await client.post('/api/auth/register', customer)).status, 201);
      const order = await client.post('/api/orders', { delivery: 'recogida', lines: [{ sku: seedPart.sku, quantity: 1 }] });
      assert.equal(order.status, 201);
      orderId = order.json.id;
    } finally {
      one.stop();
    }

    const second = await openPg(first.db.shared);
    const two = await serve(second.store);
    try {
      const client = createClient(two.baseUrl);
      const login = await client.post('/api/auth/login', { identifier: customer.email, password: customer.password });
      assert.equal(login.status, 200);
      assert.equal(login.json.kind, 'customer');
      const mine = (await client.get('/api/my/orders')).json;
      assert.deepEqual(mine.map((o) => o.id), [orderId]);
      const duplicate = await createClient(two.baseUrl).post('/api/auth/register', customer);
      assert.equal(duplicate.status, 409);

      const ownerClient = createClient(two.baseUrl);
      await ownerClient.post('/api/auth/login', { identifier: admin.email, password: admin.password });
      const listed = (await ownerClient.get('/api/customers')).json.items;
      assert.equal(listed.length, 1);
      assert.equal((await ownerClient.get(`/api/orders/${orderId}`)).json.customerId, login.json.profile.id);
      assert.equal((await ownerClient.patch(`/api/customers/${login.json.profile.id}`, { active: false })).status, 200);
      assert.equal((await client.get('/api/my/profile')).status, 401);
    } finally {
      two.stop();
    }

    const third = await openPg(first.db.shared);
    assert.equal(third.store.collection('customers')[0].active, false, 'el cambio se guardó');
    assert.equal(third.store.collection('customers')[0].sessionVersion, 2);
  });
});

test('ORDER_CONTACT sigue sirviendo a las pruebas de servicio (compra sin cuenta a nivel de servicio)', async () => {
  const admin = await createTestAdmin();
  const services = createServices(new JsonStore({ initialData: seed }), { admin: admin.config });
  const receipt = await services.orders.placeOrder({ ...ORDER_CONTACT, lines: lines() });
  assert.equal(receipt.status, 'pendiente');
  assert.equal('customerId' in services.orders.get(receipt.id), false);
});
