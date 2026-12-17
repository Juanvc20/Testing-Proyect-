import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import {
  createTestAdmin, startTestServer, createClient, openEventStream, ORDER_CONTACT, seed, registerCustomer,
} from './testKit.js';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { PostgresStore } from '../src/repositories/postgresStore.js';
import { createServices, createApp } from '../src/app.js';
import { createApiRouter } from '../src/http/routes.js';
import { describeRoutePolicies, ACCESS } from '../src/http/middleware/access.js';
import { AuthService } from '../src/services/authService.js';
import { UserService } from '../src/services/userService.js';
import { LoginRateLimiter, MAX_FAILED_ATTEMPTS } from '../src/services/loginRateLimiter.js';
import { signSession } from '../src/services/sessionToken.js';
import { MIN_PASSWORD_LENGTH } from '../src/services/passwordHasher.js';
import {
  validateNewUser, validateUserUpdate, toUserView, PASSWORD_MIN_LENGTH, USERNAME_PATTERN,
} from '../src/domain/user.js';
import { ROLES, audienceOf, AUDIENCES } from '../src/domain/roles.js';
import {
  redactPart, redactInventorySummary, redactRequisition, redactComplaintList,
} from '../src/domain/redaction.js';
import { ValidationError, ConflictError, UnauthorizedError, TooManyRequestsError, ForbiddenError } from '../src/domain/errors.js';

const SKU = seed.parts[0].sku;
const SUPPLIER = seed.parts[0].supplier;
const ORDER_ID = seed.orders[0].id;
const INTERNAL_COST_FIELDS = ['cost', 'margin', 'supplier'];
const SESSION_STARTED_AT = Date.UTC(2026, 0, 1, 12, 0, 0);
const strongPassword = () => `${randomBytes(9).toString('hex')}Aa1`;

// ---------------------------------------------------------------------------------------------
// Dominio
// ---------------------------------------------------------------------------------------------
describe('Dominio de usuarios', () => {
  const valid = { username: 'Maria.Lopez', displayName: '  María López ', role: 'vendedor', password: 'clave-larga-1' };

  test('normaliza usuario (minúsculas) y nombre, y acepta los dos roles', () => {
    assert.deepEqual(validateNewUser(valid), {
      username: 'maria.lopez', displayName: 'María López', role: 'vendedor', password: 'clave-larga-1',
    });
    assert.equal(validateNewUser({ ...valid, role: 'dueno' }).role, 'dueno');
  });

  test('rechaza usuario, nombre, rol y contraseña inválidos con la lista de campos', () => {
    const bad = [
      { ...valid, username: 'ab' },
      { ...valid, username: 'x'.repeat(41) },
      { ...valid, username: 'con espacio' },
      { ...valid, username: 'a@b.test' },
      { ...valid, displayName: '' },
      { ...valid, displayName: 'x'.repeat(61) },
      { ...valid, role: 'admin' },
      { ...valid, password: 'corta' },
      { ...valid, password: 'x'.repeat(257) },
      { ...valid, username: 'maria.lopez', password: 'Maria.Lopez' },
      { ...valid, passwordHash: 'x' },
      null,
      [],
    ];
    for (const input of bad) {
      assert.throws(() => validateNewUser(input), (error) => error instanceof ValidationError, JSON.stringify(input));
    }
    assert.equal(PASSWORD_MIN_LENGTH, MIN_PASSWORD_LENGTH);
    assert.equal(USERNAME_PATTERN.test('a.b_c-9'), true);
  });

  test('la actualización solo admite displayName, role, active y password, al menos uno', () => {
    assert.deepEqual(validateUserUpdate({ active: false, role: 'vendedor' }, { username: 'ana' }), { active: false, role: 'vendedor' });
    for (const input of [{}, { username: 'otro' }, { passwordHash: 'x' }, { sessionVersion: 9 }, { active: 'no' }, { role: 'x' },
      { password: 'ana' }, { password: 'corta' }, { displayName: ' ' }]) {
      assert.throws(() => validateUserUpdate(input, { username: 'ana' }), ValidationError, JSON.stringify(input));
    }
    assert.throws(() => validateUserUpdate({ password: 'anaanaanaana'.slice(0, 3) }, { username: 'ana' }), ValidationError);
    assert.throws(() => validateUserUpdate({ password: 'usuario.largo' }, { username: 'usuario.largo' }), ValidationError, 'igual al usuario');
  });

  test('la vista nunca incluye passwordHash ni sessionVersion', () => {
    const view = toUserView({
      id: 'US-0001', username: 'ana', displayName: 'Ana', role: 'vendedor', active: true, passwordHash: 'h', sessionVersion: 3,
      createdAt: 'a', updatedAt: 'b', lastLoginAt: 'c',
    });
    assert.deepEqual(Object.keys(view).sort(), ['active', 'createdAt', 'displayName', 'id', 'lastLoginAt', 'role', 'updatedAt', 'username']);
  });

  test('audienceOf: sin sesión es público, solo el Dueño es owner y un rol desconocido es vendedor', () => {
    assert.equal(audienceOf(null), AUDIENCES.PUBLIC);
    assert.equal(audienceOf({ role: ROLES.OWNER }), AUDIENCES.OWNER);
    assert.equal(audienceOf({ role: ROLES.SELLER }), AUDIENCES.SELLER);
    assert.equal(audienceOf({ role: 'otro' }), AUDIENCES.SELLER);
  });

  test('las redacciones son puras: no modifican la entrada y el Dueño lo recibe todo', () => {
    const part = { sku: 'A', cost: 1, margin: 50, supplier: 'S', price: 2 };
    const frozen = Object.freeze({ ...part });
    assert.deepEqual(redactPart(frozen, AUDIENCES.SELLER), { sku: 'A', price: 2 });
    assert.equal(redactPart(frozen, AUDIENCES.OWNER), frozen);
    assert.equal('valueAtCost' in redactInventorySummary({ valueAtCost: 1, transitValueAtCost: 2, valueAtPrice: 3 }, AUDIENCES.SELLER), false);
    const requisition = { lines: [{ unitCost: 1, supplier: 's', unitPrice: 2 }], totals: { purchaseTotal: 5, potentialSales: 9 } };
    assert.deepEqual(redactRequisition(requisition, AUDIENCES.SELLER), { lines: [{ unitPrice: 2 }], totals: { potentialSales: 9 } });
    assert.deepEqual(redactComplaintList({ items: [{ id: 'q', resolutionCost: 4 }], open: 1, resolutionCostTotal: 4 }, AUDIENCES.SELLER), { items: [{ id: 'q' }], open: 1 });
  });
});

// ---------------------------------------------------------------------------------------------
// Servicio de autenticación con los dos tipos de login
// ---------------------------------------------------------------------------------------------
describe('AuthService con Dueño integrado y usuarios guardados', () => {
  const makeEnvironment = async (options = {}) => {
    const admin = await createTestAdmin();
    const store = new JsonStore({ initialData: seed });
    let now = SESSION_STARTED_AT;
    const clock = () => new Date(now);
    const services = createServices(store, { clock, admin: { ...admin.config, ...options } });
    const create = async (role = 'vendedor', username = `user${randomBytes(3).toString('hex')}`) => {
      const password = strongPassword();
      const user = await services.users.create({ username, displayName: 'Persona', role, password });
      return { ...user, password };
    };
    return { admin, services, store, create, advance: (ms) => { now += ms; } };
  };

  test('el Dueño del .env sigue entrando y su sesión lleva rol dueno', async () => {
    const { admin, services } = await makeEnvironment();
    const { token, principal } = await services.auth.login({ email: admin.email.toUpperCase(), password: admin.password }, 'ip');
    assert.equal(principal.role, 'dueno');
    assert.equal(principal.builtIn, true);
    assert.equal(services.auth.sessionOf(token).principal.role, 'dueno');
  });

  test('un token del Dueño anterior a la Etapa 5 (sin rol) sigue valiendo como Dueño', async () => {
    const { admin, services } = await makeEnvironment();
    const legacy = signSession(admin.config.sessionSecret, { email: admin.email, now: SESSION_STARTED_AT });
    assert.equal(services.auth.sessionOf(legacy).principal.role, 'dueno');
  });

  test('un usuario guardado entra con su usuario (sin importar mayúsculas) y se guarda su último acceso', async () => {
    const { services, create } = await makeEnvironment();
    const seller = await create('vendedor', 'ana.vende');
    const { token, principal } = await services.auth.login({ email: ' ANA.Vende ', password: seller.password }, 'ip');
    assert.deepEqual([principal.role, principal.id, principal.builtIn], ['vendedor', seller.id, false]);
    assert.equal(services.auth.verifySession(token), 'ana.vende');
    assert.equal(services.users.list().items[0].lastLoginAt, new Date(SESSION_STARTED_AT).toISOString());
  });

  test('usuario inexistente, inactivo o contraseña mala dan el mismo error', async () => {
    const { services, create } = await makeEnvironment();
    const seller = await create();
    const inactive = await create();
    await services.users.update(inactive.id, { active: false }, null);
    const errors = await Promise.all([
      services.auth.login({ email: seller.username, password: 'incorrecta-123' }, 'a').catch((e) => e),
      services.auth.login({ email: 'no.existe', password: 'incorrecta-123' }, 'b').catch((e) => e),
      services.auth.login({ email: inactive.username, password: inactive.password }, 'c').catch((e) => e),
    ]);
    for (const error of errors) assert.ok(error instanceof UnauthorizedError);
    assert.deepEqual(new Set(errors.map((e) => e.message)), new Set(['Credenciales incorrectas']));
  });

  test('el límite de intentos también cuenta los usuarios que no existen', async () => {
    const { admin, services } = await makeEnvironment();
    const auth = new AuthService({ ...admin.config, users: services.auth.users, limiter: new LoginRateLimiter() });
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
      await assert.rejects(auth.login({ email: 'fantasma', password: 'cualquiera-123' }, 'ip'), UnauthorizedError);
    }
    await assert.rejects(auth.login({ email: 'fantasma', password: 'cualquiera-123' }, 'ip'), TooManyRequestsError);
  });

  test('revalida en cada llamada: desactivar, restablecer contraseña o cambiar el rol cortan la sesión', async () => {
    const { services, create } = await makeEnvironment();
    const loginOf = async (user) => (await services.auth.login({ email: user.username, password: user.password }, `ip-${user.id}`)).token;

    const a = await create();
    const tokenA = await loginOf(a);
    assert.equal(services.auth.verifySession(tokenA), a.username);
    await services.users.update(a.id, { active: false }, null);
    assert.equal(services.auth.verifySession(tokenA), null, 'desactivado');
    await services.users.update(a.id, { active: true }, null);
    assert.equal(services.auth.verifySession(tokenA), null, 'reactivar no resucita la sesión anterior');

    const b = await create();
    const tokenB = await loginOf(b);
    await services.users.update(b.id, { password: strongPassword() }, null);
    assert.equal(services.auth.verifySession(tokenB), null, 'contraseña restablecida');

    const c = await create();
    const tokenC = await loginOf(c);
    await services.users.update(c.id, { role: 'dueno' }, null);
    assert.equal(services.auth.verifySession(tokenC), null, 'rol cambiado');

    const d = await create();
    const tokenD = await loginOf(d);
    await services.users.update(d.id, { displayName: 'Otro nombre' }, null);
    assert.equal(services.auth.verifySession(tokenD), d.username, 'editar el nombre no corta la sesión');

    const e = await create();
    const tokenE = await loginOf(e);
    await services.auth.users.remove(e.id);
    assert.equal(services.auth.verifySession(tokenE), null, 'usuario eliminado');
  });

  test('un token firmado con otro rol o versión que el guardado no vale', async () => {
    const { admin, services, create } = await makeEnvironment();
    const seller = await create();
    const now = SESSION_STARTED_AT;
    const secret = admin.config.sessionSecret;
    const forgedRole = signSession(secret, { email: seller.username, role: 'dueno', uid: seller.id, sv: 1, now });
    const forgedVersion = signSession(secret, { email: seller.username, role: 'vendedor', uid: seller.id, sv: 99, now });
    const honest = signSession(secret, { email: seller.username, role: 'vendedor', uid: seller.id, sv: 1, now });
    assert.equal(services.auth.verifySession(forgedRole), null);
    assert.equal(services.auth.verifySession(forgedVersion), null);
    assert.equal(services.auth.verifySession(honest), seller.username);
  });

  test('cambiar la contraseña: exige la actual, valida la nueva y devuelve un token vivo mientras el viejo muere', async () => {
    const { services, create } = await makeEnvironment();
    const seller = await create();
    const { token, principal } = await services.auth.login({ email: seller.username, password: seller.password }, 'ip');
    await assert.rejects(services.auth.changePassword(principal, { currentPassword: 'no-es-esta-1', newPassword: strongPassword() }, 'ip'), ValidationError);
    await assert.rejects(services.auth.changePassword(principal, { currentPassword: seller.password, newPassword: 'corta' }, 'ip'), ValidationError);
    await assert.rejects(services.auth.changePassword(principal, { currentPassword: seller.password, newPassword: seller.password }, 'ip'), ValidationError);
    await assert.rejects(services.auth.changePassword(principal, { currentPassword: seller.password, newPassword: seller.username }, 'ip'), ValidationError, 'igual al usuario');

    const next = strongPassword();
    const changed = await services.auth.changePassword(principal, { currentPassword: seller.password, newPassword: next }, 'ip');
    assert.equal(services.auth.verifySession(token), null);
    assert.equal(services.auth.verifySession(changed.token), seller.username);
    await assert.rejects(services.auth.login({ email: seller.username, password: seller.password }, 'otra'), UnauthorizedError);
    await services.auth.login({ email: seller.username, password: next }, 'otra');
  });

  test('el Dueño integrado no cambia su contraseña por la API (403 con la instrucción)', async () => {
    const { admin, services } = await makeEnvironment();
    const { principal } = await services.auth.login({ email: admin.email, password: admin.password }, 'ip');
    await assert.rejects(services.auth.changePassword(principal, { currentPassword: 'x', newPassword: 'y' }, 'ip'), (error) => error instanceof ForbiddenError && /admin:setup/.test(error.message));
  });

  test('UserService: el nombre del Dueño integrado queda reservado y el usuario es único sin importar mayúsculas', async () => {
    const store = new JsonStore({ initialData: seed });
    const users = new UserService({ users: createServices(store, {}).users.users, ownerEmail: 'Duenio' });
    await assert.rejects(users.create({ username: 'duenio', displayName: 'X', role: 'vendedor', password: strongPassword() }), ConflictError);
    await users.create({ username: 'repetido', displayName: 'X', role: 'vendedor', password: strongPassword() });
    await assert.rejects(users.create({ username: 'REPETIDO', displayName: 'Y', role: 'vendedor', password: strongPassword() }), ConflictError);
  });
});

// ---------------------------------------------------------------------------------------------
// HTTP: matriz ruta × rol, redacción y gestión de usuarios
// ---------------------------------------------------------------------------------------------
describe('Roles por HTTP', () => {
  let admin;
  let server;
  let owner;
  let storedOwner;
  let seller;
  let anonymous;
  let customer;
  const credentials = {};

  const loginAs = async (username, password) => {
    const client = createClient(server.baseUrl);
    const res = await client.post('/api/admin/login', { email: username, password });
    assert.equal(res.status, 200, `login de ${username}: ${res.text}`);
    return client;
  };

  const createUser = async (role, username = `u${randomBytes(4).toString('hex')}`) => {
    const password = strongPassword();
    const res = await owner.post('/api/users', { username, displayName: `Persona ${username}`, role, password });
    assert.equal(res.status, 201, res.text);
    return { ...res.json, password };
  };

  before(async () => {
    admin = await createTestAdmin();
    server = await startTestServer({ admin: admin.config, heartbeatMs: 50 });
    anonymous = createClient(server.baseUrl);
    customer = (await registerCustomer(server.baseUrl)).client;
    owner = await loginAs(admin.email, admin.password);
    credentials.seller = await createUser('vendedor', 'vendedor.uno');
    credentials.storedOwner = await createUser('dueno', 'dueno.dos');
    seller = await loginAs('vendedor.uno', credentials.seller.password);
    storedOwner = await loginAs('dueno.dos', credentials.storedOwner.password);
  });

  after(() => server.close());

  // ---- Matriz ruta × rol ------------------------------------------------------------------
  // [método, ruta del enrutador, URL concreta (sin efectos: recursos que no existen), cuerpo, política]
  const MATRIX = [
    ['GET', '/health', '/api/health', undefined, ACCESS.PUBLIC],
    ['POST', '/auth/login', '/api/auth/login', {}, ACCESS.PUBLIC],
    ['POST', '/auth/register', '/api/auth/register', {}, ACCESS.PUBLIC],
    ['POST', '/auth/logout', '/api/auth/logout', undefined, ACCESS.PUBLIC],
    ['GET', '/auth/me', '/api/auth/me', undefined, ACCESS.PUBLIC],
    ['POST', '/admin/login', '/api/admin/login', {}, ACCESS.PUBLIC],
    ['POST', '/admin/logout', '/api/admin/logout', undefined, ACCESS.PUBLIC],
    ['GET', '/admin/me', '/api/admin/me', undefined, ACCESS.SESSION],
    ['POST', '/admin/password', '/api/admin/password', {}, ACCESS.SESSION],
    ['GET', '/events', '/api/events', undefined, ACCESS.PUBLIC],
    ['GET', '/categories', '/api/categories', undefined, ACCESS.PUBLIC],
    ['GET', '/vehicles', '/api/vehicles', undefined, ACCESS.PUBLIC],
    ['GET', '/origins', '/api/origins', undefined, ACCESS.PUBLIC],
    ['GET', '/parts', '/api/parts', undefined, ACCESS.PUBLIC],
    ['GET', '/parts/:sku', `/api/parts/${SKU}`, undefined, ACCESS.PUBLIC],
    ['POST', '/parts', '/api/parts', {}, ACCESS.OWNER],
    ['PUT', '/parts/:sku', '/api/parts/ZZ-NO-EXISTE', {}, ACCESS.OWNER],
    ['DELETE', '/parts/:sku', '/api/parts/ZZ-NO-EXISTE', undefined, ACCESS.OWNER],
    ['POST', '/parts/:sku/stock', '/api/parts/ZZ-NO-EXISTE/stock', {}, ACCESS.OWNER],
    ['PATCH', '/parts/:sku/price', '/api/parts/ZZ-NO-EXISTE/price', { price: 5 }, ACCESS.OWNER],
    ['GET', '/movements', '/api/movements', undefined, ACCESS.OWNER],
    ['GET', '/inventory/summary', '/api/inventory/summary', undefined, ACCESS.STAFF],
    ['GET', '/orders', '/api/orders', undefined, ACCESS.STAFF],
    ['GET', '/orders/:id', '/api/orders/PD-NO-EXISTE', undefined, ACCESS.STAFF],
    ['POST', '/orders', '/api/orders', {}, ACCESS.CUSTOMER],
    ['POST', '/orders/:id/payment', '/api/orders/PD-NO-EXISTE/payment', { method: 'efectivo' }, ACCESS.STAFF],
    ['PATCH', '/orders/:id/status', '/api/orders/PD-NO-EXISTE/status', { status: 'enviado' }, ACCESS.STAFF],
    ['GET', '/requisition/today', '/api/requisition/today', undefined, ACCESS.STAFF],
    ['GET', '/requisition/requests', '/api/requisition/requests', undefined, ACCESS.STAFF],
    ['POST', '/requisition/requests', '/api/requisition/requests', {}, ACCESS.STAFF],
    ['PATCH', '/requisition/requests/:id', '/api/requisition/requests/SC-NO-EXISTE', { status: 'Pedida' }, ACCESS.STAFF],
    ['GET', '/complaints', '/api/complaints', undefined, ACCESS.STAFF],
    ['POST', '/complaints', '/api/complaints', {}, ACCESS.STAFF],
    ['PATCH', '/complaints/:id', '/api/complaints/QJ-NO-EXISTE', { status: 'Resuelta' }, ACCESS.STAFF],
    ['GET', '/used-vehicles', '/api/used-vehicles', undefined, ACCESS.PUBLIC],
    ['GET', '/used-vehicles/:sku', '/api/used-vehicles/VH-NO-EXISTE', undefined, ACCESS.PUBLIC],
    ['POST', '/used-vehicles', '/api/used-vehicles', {}, ACCESS.STAFF],
    ['PUT', '/used-vehicles/:sku', '/api/used-vehicles/VH-NO-EXISTE', {}, ACCESS.STAFF],
    ['PATCH', '/used-vehicles/:sku/status', '/api/used-vehicles/VH-NO-EXISTE/status', { status: 'vendido' }, ACCESS.STAFF],
    ['DELETE', '/used-vehicles/:sku', '/api/used-vehicles/VH-NO-EXISTE', undefined, ACCESS.STAFF],
    ['POST', '/used-vehicles/:sku/requests', '/api/used-vehicles/VH-NO-EXISTE/requests', {}, ACCESS.CUSTOMER],
    ['GET', '/vehicle-requests', '/api/vehicle-requests', undefined, ACCESS.STAFF],
    ['PATCH', '/vehicle-requests/:id', '/api/vehicle-requests/SV-9999', { status: 'contactada' }, ACCESS.STAFF],
    ['GET', '/users', '/api/users', undefined, ACCESS.OWNER],
    ['POST', '/users', '/api/users', {}, ACCESS.OWNER],
    ['PATCH', '/users/:id', '/api/users/US-9999', { active: true }, ACCESS.OWNER],
    ['GET', '/my/orders', '/api/my/orders', undefined, ACCESS.CUSTOMER],
    ['GET', '/my/orders/:id', '/api/my/orders/PD-NO-EXISTE', undefined, ACCESS.CUSTOMER],
    ['GET', '/my/vehicle-requests', '/api/my/vehicle-requests', undefined, ACCESS.CUSTOMER],
    ['GET', '/my/profile', '/api/my/profile', undefined, ACCESS.CUSTOMER],
    ['PATCH', '/my/profile', '/api/my/profile', {}, ACCESS.CUSTOMER],
    ['POST', '/my/password', '/api/my/password', {}, ACCESS.CUSTOMER],
    ['GET', '/customers', '/api/customers', undefined, ACCESS.STAFF],
    ['PATCH', '/customers/:id', '/api/customers/CL-9999', { active: true }, ACCESS.OWNER],
  ];

  // Perfiles: anónimo, cliente (cuenta de la tienda), vendedor, Dueño integrado y Dueño guardado.
  const PROFILES = ['anonimo', 'cliente', 'vendedor', 'dueno', 'dueno-guardado'];
  const ALLOWED = Object.freeze({
    [ACCESS.PUBLIC]: new Set(PROFILES),
    [ACCESS.SESSION]: new Set(['vendedor', 'dueno', 'dueno-guardado']),
    [ACCESS.STAFF]: new Set(['vendedor', 'dueno', 'dueno-guardado']),
    [ACCESS.OWNER]: new Set(['dueno', 'dueno-guardado']),
    [ACCESS.CUSTOMER]: new Set(['cliente']),
  });

  /**
   * Rechazo esperado. Las políticas de administración ven al cliente como alguien sin sesión de administración (401);
   * la política de cliente da 401 sin sesión y 403 a la administración (no compra ni tiene cuenta de cliente).
   */
  const deniedStatus = (policy, principal) => {
    if (policy === ACCESS.CUSTOMER) return principal === 'anonimo' ? 401 : 403;
    return principal === 'anonimo' || principal === 'cliente' ? 401 : 403;
  };

  const clientFor = (name) => ({
    anonimo: anonymous, cliente: customer, vendedor: seller, dueno: owner, 'dueno-guardado': storedOwner,
  })[name];

  const callRoute = async (client, method, url, body) => {
    if (url === '/api/events') {
      const controller = new AbortController();
      const response = await fetch(`${server.baseUrl}${url}`, { signal: controller.signal, headers: client.cookieValue() ? { Cookie: client.cookieValue() } : {} });
      controller.abort();
      return { status: response.status };
    }
    return ({
      GET: () => client.get(url),
      POST: () => client.post(url, body),
      PUT: () => client.put(url, body),
      PATCH: () => client.patch(url, body),
      DELETE: () => client.delete(url),
    })[method]();
  };

  test('toda ruta de /api declara una política explícita y la matriz de la prueba las cubre exactamente', () => {
    const router = createApiRouter(createServices(new JsonStore({ initialData: seed }), {}));
    const declared = describeRoutePolicies(router);
    assert.ok(declared.length > 0);
    const missing = declared.filter((route) => !route.policy).map((route) => `${route.method} ${route.path}`);
    assert.deepEqual(missing, [], 'rutas sin política de acceso (usa guard.public|session|staff|owner)');

    const key = (method, routePath) => `${method} ${routePath}`;
    const fromRouter = new Map(declared.map((route) => [key(route.method, route.path), route.policy]));
    const fromMatrix = new Map(MATRIX.map(([method, routePath, , , policy]) => [key(method, routePath), policy]));
    assert.deepEqual([...fromMatrix.keys()].sort(), [...fromRouter.keys()].sort(), 'la matriz debe listar todas las rutas, ni más ni menos');
    for (const [route, policy] of fromRouter) assert.equal(fromMatrix.get(route), policy, `política de ${route}`);
  });

  for (const [method, routePath, url, body, policy] of MATRIX) {
    for (const principal of PROFILES) {
      const allowed = ALLOWED[policy].has(principal);
      const expectation = allowed ? 'permitido' : String(deniedStatus(policy, principal));
      test(`${method} ${routePath} · ${principal} → ${expectation}`, async () => {
        // El cierre de sesión revoca el token: se prueba con un cliente propio para no matar las sesiones compartidas.
        const client = routePath.endsWith('/logout') ? createClient(server.baseUrl) : clientFor(principal);
        const res = await callRoute(client, method, url, body);
        if (allowed) {
          // /auth/me es pública pero responde 401 por sí misma a quien no tiene ninguna sesión.
          if (routePath === '/auth/me' && principal === 'anonimo') {
            assert.equal(res.status, 401);
            return;
          }
          // El Dueño integrado recibe 403 en /admin/password por otra razón (se cambia con admin:setup), no por su rol.
          if (routePath === '/admin/password' && principal === 'dueno') {
            assert.equal(res.status, 403);
            assert.match(res.json.error, /admin:setup/);
            return;
          }
          assert.notEqual(res.status, 401, 'no debe pedir sesión');
          assert.notEqual(res.status, 403, 'no debe negar el permiso');
          return;
        }
        assert.equal(res.status, deniedStatus(policy, principal));
        assert.ok(res.json?.error, 'el rechazo trae un mensaje claro');
      });
    }
  }

  test('el 403 del vendedor nombra su rol y el 401 pide iniciar sesión', async () => {
    const forbidden = await seller.get('/api/movements');
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.json.error, 'Tu rol (Vendedor) no tiene permiso para esta acción');
    assert.equal((await anonymous.get('/api/movements')).json.error, 'Inicia sesión para continuar');
  });

  // ---- Redacción para el vendedor ---------------------------------------------------------
  describe('el servidor redacta los datos de costo para el vendedor', () => {
    const noInternal = (value, fields = INTERNAL_COST_FIELDS) => {
      const text = JSON.stringify(value);
      for (const field of fields) assert.equal(text.includes(`"${field}"`), false, `aparece ${field}`);
    };

    test('GET /api/parts y /api/parts/:sku: sin costo, margen ni proveedor; el Dueño sí los ve', async () => {
      const list = await seller.get('/api/parts?sort=sku');
      assert.equal(list.status, 200);
      assert.equal(list.json.total, seed.parts.length);
      noInternal(list.json);
      assert.ok(list.json.items.every((part) => 'price' in part && 'stock' in part && 'minStock' in part), 'el resto del inventario sigue visible');
      const one = await seller.get(`/api/parts/${SKU}`);
      noInternal(one.json);
      assert.equal(one.json.price, seed.parts[0].price);

      const full = await owner.get(`/api/parts/${SKU}`);
      assert.equal(full.json.cost, seed.parts[0].cost);
      assert.equal(full.json.supplier, SUPPLIER);
      assert.ok('margin' in full.json);
    });

    test('el vendedor no puede ordenar ni buscar por lo que no ve', async () => {
      for (const sort of ['cost', 'margin', 'supplier']) assert.equal((await seller.get(`/api/parts?sort=${sort}`)).status, 400, sort);
      assert.equal((await owner.get('/api/parts?sort=cost')).status, 200);
      const bySupplier = `/api/parts?q=${encodeURIComponent(SUPPLIER)}`;
      assert.ok((await owner.get(bySupplier)).json.total >= 1);
      assert.equal((await seller.get(bySupplier)).json.total, 0, 'buscar por proveedor revelaría el dato');
    });

    test('GET /api/inventory/summary: sin valor a costo (ni del tránsito)', async () => {
      const summary = await seller.get('/api/inventory/summary');
      noInternal(summary.json, ['valueAtCost', 'transitValueAtCost']);
      assert.ok(summary.json.valueAtPrice > 0);
      assert.ok('valueAtCost' in (await owner.get('/api/inventory/summary')).json);
    });

    test('requisa: sin costo unitario, proveedor ni total de compra; solicitudes sin costo estimado ni proveedor', async () => {
      const created = await owner.post('/api/requisition/requests', {
        name: 'Faro trasero', vehicle: 'Tesla Model 3 2021', quantity: 2, estimatedCost: 30, estimatedPrice: 55, supplier: 'ProveedorSecreto',
      });
      assert.equal(created.status, 201);

      const today = await seller.get('/api/requisition/today');
      assert.ok(today.json.lines.length > 0);
      noInternal(today.json, ['unitCost', 'supplier', 'purchaseTotal']);
      assert.ok(today.json.totals.potentialSales > 0 && today.json.lines.every((line) => 'unitPrice' in line));
      const ownerToday = await owner.get('/api/requisition/today');
      assert.ok('purchaseTotal' in ownerToday.json.totals && ownerToday.json.lines.every((line) => 'unitCost' in line && 'supplier' in line));

      const requests = await seller.get('/api/requisition/requests');
      noInternal(requests.json, ['estimatedCost', 'supplier']);
      assert.ok(requests.json.some((request) => request.id === created.json.id));
      assert.ok((await owner.get('/api/requisition/requests')).json.every((request) => 'estimatedCost' in request));

      const marked = await seller.patch(`/api/requisition/requests/${created.json.id}`, { status: 'Pedida' });
      assert.equal(marked.status, 200);
      noInternal(marked.json, ['estimatedCost', 'supplier']);
    });

    test('el vendedor crea solicitudes sin costo (201 redactado) y recibe 403 si intenta fijarlo', async () => {
      const base = { name: 'Espejo', vehicle: 'Kia Rio 2019', quantity: 1, estimatedPrice: 40 };
      const costly = await seller.post('/api/requisition/requests', { ...base, estimatedCost: 10 });
      assert.equal(costly.status, 403);
      assert.match(costly.json.error, /estimatedCost/);
      assert.equal((await seller.post('/api/requisition/requests', { ...base, supplier: 'X' })).status, 403);
      const fine = await seller.post('/api/requisition/requests', { ...base, estimatedCost: 0, supplier: '' });
      assert.equal(fine.status, 201);
      noInternal(fine.json, ['estimatedCost', 'supplier']);
    });

    test('quejas: el costo de la solución y su total son internos; el vendedor crea y cambia estados', async () => {
      const ownerComplaint = await owner.post('/api/complaints', { orderId: ORDER_ID, detail: 'Llegó golpeado', resolutionCost: 12.5 });
      assert.equal(ownerComplaint.status, 201);
      assert.equal(ownerComplaint.json.resolutionCost, 12.5);

      const list = await seller.get('/api/complaints');
      noInternal(list.json, ['resolutionCost', 'resolutionCostTotal']);
      assert.ok(list.json.items.length >= 1 && list.json.items.every((c) => 'orderAmount' in c), 'el monto del pedido sí se ve');
      assert.ok((await owner.get('/api/complaints')).json.resolutionCostTotal >= 12.5);

      const forbidden = await seller.post('/api/complaints', { orderId: ORDER_ID, detail: 'x', resolutionCost: 5 });
      assert.equal(forbidden.status, 403);
      assert.match(forbidden.json.error, /resolutionCost/);
      const created = await seller.post('/api/complaints', { orderId: ORDER_ID, detail: 'Falta una pieza' });
      assert.equal(created.status, 201);
      noInternal(created.json, ['resolutionCost']);
      const moved = await seller.patch(`/api/complaints/${created.json.id}`, { status: 'En proceso' });
      assert.equal(moved.status, 200);
      noInternal(moved.json, ['resolutionCost']);
    });

    test('ninguna respuesta con sesión de vendedor filtra "cost", "margin" ni "supplier" (barrido de lecturas)', async () => {
      const reads = ['/api/parts', `/api/parts/${SKU}`, '/api/inventory/summary', '/api/orders', '/api/requisition/today', '/api/requisition/requests',
        '/api/complaints', '/api/used-vehicles', '/api/admin/me', '/api/categories', '/api/vehicles', '/api/origins'];
      for (const url of reads) {
        const res = await seller.get(url);
        assert.equal(res.status, 200, url);
        const text = res.text;
        for (const field of [...INTERNAL_COST_FIELDS, 'valueAtCost', 'purchaseTotal', 'unitCost', 'estimatedCost', 'resolutionCost', 'passwordHash', 'sessionVersion']) {
          assert.equal(text.includes(`"${field}"`), false, `${url} contiene ${field}`);
        }
      }
    });
  });

  // ---- Lo que el vendedor sí puede hacer y la auditoría -------------------------------------
  describe('operación del vendedor y auditoría', () => {
    test('registra pago y avanza un pedido; el historial guarda su usuario como actor', async () => {
      const part = seed.parts.find((p) => p.stock >= 2);
      const placed = await (await registerCustomer(server.baseUrl)).client.post('/api/orders', { ...ORDER_CONTACT, lines: [{ sku: part.sku, quantity: 1 }] });
      assert.equal(placed.status, 201);
      const paid = await seller.post(`/api/orders/${placed.json.id}/payment`, { method: 'efectivo' });
      assert.equal(paid.status, 200);
      assert.equal(paid.json.payment.actor, 'vendedor.uno');
      const shipped = await seller.patch(`/api/orders/${placed.json.id}/status`, { status: 'enviado' });
      assert.equal(shipped.json.history.at(-1).actor, 'vendedor.uno');
      const cancelled = await owner.patch(`/api/orders/${(await (await registerCustomer(server.baseUrl)).client.post('/api/orders', { ...ORDER_CONTACT, lines: [{ sku: part.sku, quantity: 1 }] })).json.id}/status`, { status: 'cancelado' });
      assert.equal(cancelled.json.history.at(-1).actor, admin.email);
    });

    test('los movimientos de stock guardan el usuario del Dueño guardado que actuó', async () => {
      const res = await storedOwner.post(`/api/parts/${SKU}/stock`, { delta: 1, reason: 'entrada' });
      assert.equal(res.status, 200);
      assert.equal(res.json.movement.actor, 'dueno.dos');
    });

    test('el vendedor gestiona vehículos usados (alta, estado y baja)', async () => {
      const created = await seller.post('/api/used-vehicles', {
        brand: 'Mazda', model: '3', year: 2018, mileage: 50000, price: 9000, description: 'Buen estado',
      });
      assert.equal(created.status, 201);
      assert.equal((await seller.patch(`/api/used-vehicles/${created.json.sku}/status`, { status: 'reservado' })).status, 200);
      assert.equal((await seller.delete(`/api/used-vehicles/${created.json.sku}`)).status, 204);
    });

    test('el inventario es de solo lectura para el vendedor: ninguna escritura llega a cambiar datos', async () => {
      const before = (await owner.get(`/api/parts/${SKU}`)).json;
      await seller.put(`/api/parts/${SKU}`, { ...before, name: 'Hackeada' });
      await seller.post(`/api/parts/${SKU}/stock`, { delta: 5, reason: 'entrada' });
      await seller.patch(`/api/parts/${SKU}/price`, { price: 1 });
      await seller.delete(`/api/parts/${SKU}`);
      assert.deepEqual((await owner.get(`/api/parts/${SKU}`)).json, before);
    });
  });

  // ---- Gestión de usuarios ------------------------------------------------------------------
  describe('API de usuarios', () => {
    test('GET /api/users lista las cuentas guardadas y avisa del Dueño integrado, sin secretos', async () => {
      const res = await owner.get('/api/users');
      assert.equal(res.status, 200);
      assert.ok(res.json.items.some((user) => user.username === 'vendedor.uno' && user.role === 'vendedor' && user.active));
      assert.equal(res.json.builtInOwner.username, admin.email.toLowerCase());
      for (const word of ['passwordHash', 'sessionVersion', credentials.seller.password]) assert.equal(res.text.includes(word), false, word);
    });

    test('POST /api/users: crea con id US-####, normaliza el usuario y no devuelve secretos', async () => {
      const password = strongPassword();
      const res = await owner.post('/api/users', { username: 'Nuevo.Usuario', displayName: 'Nuevo', role: 'vendedor', password });
      assert.equal(res.status, 201);
      assert.match(res.json.id, /^US-\d{4}$/);
      assert.equal(res.json.username, 'nuevo.usuario');
      assert.equal(res.json.active, true);
      for (const word of ['passwordHash', 'sessionVersion', password]) assert.equal(res.text.includes(word), false, word);
      await loginAs('NUEVO.usuario', password);
    });

    test('POST /api/users: 400 por datos inválidos y 409 por usuario repetido', async () => {
      const valid = { username: 'valido.uno', displayName: 'Válido', role: 'vendedor', password: strongPassword() };
      for (const bad of [{ ...valid, username: 'a' }, { ...valid, role: 'admin' }, { ...valid, password: 'corta' }, { ...valid, displayName: '' },
        { ...valid, username: admin.email }, { ...valid, password: 'valido.uno' }]) {
        const res = await owner.post('/api/users', bad);
        assert.equal(res.status, 400, JSON.stringify(bad));
        assert.ok(Array.isArray(res.json.details));
      }
      assert.equal((await owner.post('/api/users', valid)).status, 201);
      assert.equal((await owner.post('/api/users', { ...valid, username: 'VALIDO.UNO' })).status, 409);
      assert.equal((await owner.post('/api/users', { ...valid, username: 'vendedor.uno' })).status, 409);
    });

    test('PATCH /api/users/:id: 404, 400 y campos prohibidos', async () => {
      const user = await createUser('vendedor');
      assert.equal((await owner.patch('/api/users/US-9999', { active: false })).status, 404);
      for (const bad of [{}, { username: 'otro' }, { passwordHash: 'x' }, { sessionVersion: 0 }, { role: 'root' }, { active: 'no' }, { password: 'corta' }]) {
        assert.equal((await owner.patch(`/api/users/${user.id}`, bad)).status, 400, JSON.stringify(bad));
      }
      const renamed = await owner.patch(`/api/users/${user.id}`, { displayName: 'Nombre nuevo' });
      assert.equal(renamed.json.displayName, 'Nombre nuevo');
      assert.equal(renamed.text.includes('sessionVersion'), false);
    });

    test('desactivar corta la sesión abierta y el login; reactivar permite volver a entrar', async () => {
      const user = await createUser('vendedor');
      const session = await loginAs(user.username, user.password);
      assert.equal((await session.get('/api/inventory/summary')).status, 200);
      assert.equal((await owner.patch(`/api/users/${user.id}`, { active: false })).status, 200);
      assert.equal((await session.get('/api/inventory/summary')).status, 401, 'la sesión abierta deja de funcionar al instante');
      assert.equal((await session.get('/api/admin/me')).status, 401);
      const denied = await createClient(server.baseUrl).post('/api/admin/login', { email: user.username, password: user.password });
      assert.equal(denied.status, 401);
      assert.equal(denied.json.error, 'Credenciales incorrectas');
      await owner.patch(`/api/users/${user.id}`, { active: true });
      await loginAs(user.username, user.password);
    });

    test('restablecer la contraseña corta las sesiones y la anterior deja de valer', async () => {
      const user = await createUser('vendedor');
      const session = await loginAs(user.username, user.password);
      const next = strongPassword();
      assert.equal((await owner.patch(`/api/users/${user.id}`, { password: next })).status, 200);
      assert.equal((await session.get('/api/admin/me')).status, 401);
      assert.equal((await createClient(server.baseUrl).post('/api/admin/login', { email: user.username, password: user.password })).status, 401);
      await loginAs(user.username, next);
    });

    test('cambiar el rol corta la sesión y el usuario entra con los permisos nuevos', async () => {
      const user = await createUser('vendedor');
      const session = await loginAs(user.username, user.password);
      assert.equal((await session.get('/api/movements')).status, 403);
      assert.equal((await owner.patch(`/api/users/${user.id}`, { role: 'dueno' })).json.role, 'dueno');
      assert.equal((await session.get('/api/movements')).status, 401);
      const promoted = await loginAs(user.username, user.password);
      assert.equal((await promoted.get('/api/movements')).status, 200);
    });

    test('un Dueño guardado crea usuarios pero no puede desactivarse ni degradarse (409); otro Dueño sí puede hacerlo', async () => {
      const me = (await storedOwner.get('/api/admin/me')).json;
      assert.equal(me.role, 'dueno');
      const created = await storedOwner.post('/api/users', { username: 'creado.por.dueno', displayName: 'X', role: 'vendedor', password: strongPassword() });
      assert.equal(created.status, 201);
      const own = `/api/users/${me.id}`;
      assert.equal((await storedOwner.patch(own, { active: false })).status, 409);
      assert.equal((await storedOwner.patch(own, { role: 'vendedor' })).status, 409);
      assert.equal((await storedOwner.patch(own, { password: strongPassword() })).status, 409);
      assert.equal((await storedOwner.patch(own, { displayName: 'Mi nombre' })).status, 200);
      assert.equal((await storedOwner.patch(own, { role: 'dueno', active: true })).status, 200, 'sin cambios reales no es un bloqueo');
      assert.equal((await storedOwner.get('/api/admin/me')).status, 200, 'la sesión sigue viva');

      const other = await createUser('dueno');
      assert.equal((await storedOwner.patch(`/api/users/${other.id}`, { active: false })).status, 200);
    });

    test('el vendedor recibe 403 al gestionar usuarios', async () => {
      assert.equal((await seller.get('/api/users')).status, 403);
      assert.equal((await seller.post('/api/users', { username: 'intruso', displayName: 'X', role: 'dueno', password: strongPassword() })).status, 403);
      assert.equal((await seller.patch(`/api/users/${credentials.seller.id}`, { role: 'dueno' })).status, 403);
    });

    test('POST /api/admin/password: valida, cambia, mantiene viva la sesión actual y mata las demás', async () => {
      const user = await createUser('vendedor');
      const current = await loginAs(user.username, user.password);
      const other = await loginAs(user.username, user.password);
      const next = strongPassword();

      assert.equal((await current.post('/api/admin/password', {})).status, 400);
      assert.equal((await current.post('/api/admin/password', { currentPassword: 'incorrecta-123', newPassword: next })).status, 400);
      assert.equal((await current.post('/api/admin/password', { currentPassword: user.password, newPassword: 'corta' })).status, 400);
      assert.equal((await current.post('/api/admin/password', { currentPassword: user.password, newPassword: user.password })).status, 400);
      assert.equal((await anonymous.post('/api/admin/password', { currentPassword: 'a', newPassword: 'b' })).status, 401);

      const changed = await current.post('/api/admin/password', { currentPassword: user.password, newPassword: next });
      assert.equal(changed.status, 204);
      assert.match(changed.setCookie, /^autocore_admin=/);
      assert.equal((await current.get('/api/admin/me')).status, 200, 'la sesión actual sigue con la cookie nueva');
      assert.equal((await other.get('/api/admin/me')).status, 401, 'las demás sesiones mueren');
      assert.equal((await createClient(server.baseUrl).post('/api/admin/login', { email: user.username, password: user.password })).status, 401);
      await loginAs(user.username, next);
    });

    test('el Dueño integrado no cambia su contraseña por la API', async () => {
      const res = await owner.post('/api/admin/password', { currentPassword: admin.password, newPassword: strongPassword() });
      assert.equal(res.status, 403);
      assert.match(res.json.error, /npm run admin:setup/);
    });

    test('GET /api/admin/me devuelve usuario, nombre y rol', async () => {
      const me = (await seller.get('/api/admin/me')).json;
      assert.deepEqual([me.username, me.email, me.role, me.builtIn], ['vendedor.uno', 'vendedor.uno', 'vendedor', false]);
      assert.match(me.displayName, /Persona/);
      assert.equal((await owner.get('/api/admin/me')).json.builtIn, true);
    });
  });

  // ---- En vivo --------------------------------------------------------------------------------
  describe('SSE', () => {
    test('el vendedor recibe order.changed sin datos de costo y su flujo se cierra al desactivarlo', async () => {
      const user = await createUser('vendedor');
      const session = await loginAs(user.username, user.password);
      const stream = await openEventStream(server.baseUrl, { cookie: session.cookieValue() });
      try {
        const part = seed.parts.find((p) => p.stock >= 2);
        await (await registerCustomer(server.baseUrl)).client.post('/api/orders', { ...ORDER_CONTACT, lines: [{ sku: part.sku, quantity: 1 }] });
        const received = await stream.waitFor('event: order.changed');
        for (const field of ['cost', 'margin', 'supplier', 'passwordHash']) assert.equal(received.includes(`"${field}"`), false, field);
        await owner.patch(`/api/users/${user.id}`, { active: false });
        assert.equal(await stream.waitForClose(), true, 'la conexión del usuario desactivado se cierra');
      } finally {
        stream.close();
      }
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Almacenes: colección `users`
// ---------------------------------------------------------------------------------------------
describe('Colección users en los almacenes', () => {
  test('un db.json anterior a la Etapa 5 (sin users) arranca con la colección vacía', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ac-users-'));
    try {
      const file = path.join(dir, 'db.json');
      const { users: _omitted, ...legacy } = { ...seed, users: [] };
      writeFileSync(file, JSON.stringify(legacy));
      const store = await new JsonStore({ filePath: file }).load({ seedFile: fileURLToPath(new URL('../data/seed.json', import.meta.url)) });
      assert.deepEqual(store.collection('users'), []);
      const services = createServices(store, {});
      const created = await services.users.create({ username: 'persistido', displayName: 'P', role: 'vendedor', password: strongPassword() });
      assert.equal(created.id, 'US-0001');
      const reopened = await new JsonStore({ filePath: file }).load({});
      assert.equal(reopened.collection('users').length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const SEED_FILE = new URL('../data/seed.json', import.meta.url);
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

  test('PostgresStore: una base sin la colección users arranca con ella vacía y la marca como inicializada', async () => {
    const first = await openPg();
    await first.db.query('UPDATE meta SET value = $1::jsonb WHERE name = $2', [
      JSON.stringify(['parts', 'orders', 'complaints', 'requests', 'movements', 'usedVehicles']), 'collections',
    ]);
    const second = await openPg(first.db.shared);
    assert.deepEqual(second.store.collection('users'), []);
    const { rows } = await second.db.query('SELECT value FROM meta WHERE name = $1', ['collections']);
    assert.ok(rows[0].value.includes('users'));
    assert.equal(second.store.collection('parts').length, seed.parts.length, 'lo demás no se toca');
  });

  test('PostgresStore: usuarios, login, rol y sesión funcionan sobre la base y sobreviven a un reinicio', async () => {
    const first = await openPg();
    const admin = await createTestAdmin();
    const services = createServices(first.store, { admin: admin.config });
    const password = strongPassword();
    const user = await services.users.create({ username: 'pg.vendedor', displayName: 'PG', role: 'vendedor', password });

    const second = await openPg(first.db.shared);
    const app = createApp({ store: second.store, clientDir: tmpdir(), admin: admin.config });
    const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    try {
      const client = createClient(`http://127.0.0.1:${server.address().port}`);
      const login = await client.post('/api/admin/login', { email: 'PG.vendedor', password });
      assert.equal(login.status, 200);
      assert.equal(login.json.role, 'vendedor');
      assert.equal((await client.get('/api/movements')).status, 403);
      const parts = await client.get('/api/parts');
      assert.equal(parts.status, 200);
      assert.equal(parts.text.includes('"supplier"'), false);

      const ownerClient = createClient(`http://127.0.0.1:${server.address().port}`);
      await ownerClient.post('/api/admin/login', { email: admin.email, password: admin.password });
      assert.equal((await ownerClient.patch(`/api/users/${user.id}`, { active: false })).status, 200);
      assert.equal((await client.get('/api/admin/me')).status, 401);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

test('el hash señuelo y el de usuario comparten parámetros (mismo coste de verificación)', async () => {
  const { hashPassword } = await import('../src/services/passwordHasher.js');
  const real = await hashPassword(strongPassword());
  const admin = await createTestAdmin();
  assert.match(admin.config.passwordHash, /^scrypt\$16384\$8\$1\$/);
  assert.match(real, /^scrypt\$16384\$8\$1\$/);
  assert.ok(MIN_PASSWORD_LENGTH >= 10);
});
