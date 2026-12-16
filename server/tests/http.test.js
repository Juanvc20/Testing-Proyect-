import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SESSION_TTL_SECONDS } from '../src/services/sessionToken.js';
import {
  createTestAdmin, createFakeClientDir, startTestServer, createClient, openEventStream, ORDER_CONTACT, registerCustomer,
} from './testKit.js';
import { MAX_FAILED_ATTEMPTS } from '../src/services/loginRateLimiter.js';

const SKU = 'AC-BRK-0142'; // stock 24, costo 18.5, precio 42
const LOGIN_REQUIRED = 'Inicia sesión para continuar';
const PROTECTED_ROUTES = [
  ['POST', '/api/parts', {}],
  ['PUT', `/api/parts/${SKU}`, {}],
  ['DELETE', `/api/parts/${SKU}`, undefined],
  ['POST', `/api/parts/${SKU}/stock`, { delta: 1, reason: 'entrada' }],
  ['PATCH', `/api/parts/${SKU}/price`, { price: 50 }],
  ['GET', '/api/movements', undefined],
  ['GET', '/api/admin/me', undefined],
  ['GET', '/api/inventory/summary', undefined],
  ['GET', '/api/orders', undefined],
  ['GET', '/api/orders/PD-20871', undefined],
  ['GET', '/api/complaints', undefined],
  ['POST', '/api/complaints', {}],
  ['PATCH', '/api/complaints/QJ-0001', { status: 'Resuelta' }],
  ['GET', '/api/requisition/today', undefined],
  ['GET', '/api/requisition/requests', undefined],
  ['POST', '/api/requisition/requests', {}],
  ['PATCH', '/api/requisition/requests/SC-0001', { status: 'Pedida' }],
];
const INTERNAL_FIELDS = ['cost', 'margin', 'supplier', 'location', 'minStock', 'sold', 'stockValue'];

let admin;
let clientFiles;
let server;

before(async () => {
  admin = await createTestAdmin();
  clientFiles = createFakeClientDir();
  server = await startTestServer({ admin: admin.config, clientDir: clientFiles.dir, heartbeatMs: 50 });
});

after(async () => {
  await server.close();
  clientFiles.remove();
});

const callRoute = (client, method, url, body) => ({
  GET: () => client.get(url),
  POST: () => client.post(url, body),
  PUT: () => client.put(url, body),
  PATCH: () => client.patch(url, body),
  DELETE: () => client.delete(url),
})[method]();

const loggedInClient = async () => {
  const client = createClient(server.baseUrl);
  const res = await client.post('/api/admin/login', { email: admin.email, password: admin.password });
  assert.equal(res.status, 200);
  return client;
};

describe('Login HTTP', () => {
  test('credenciales correctas: 200, correo y cookie segura; /me responde con la sesión', async () => {
    const client = createClient(server.baseUrl);
    const res = await client.post('/api/admin/login', { email: admin.email, password: admin.password });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, {
      id: null, email: admin.email, username: admin.email, displayName: 'Dueño', role: 'dueno', builtIn: true,
    });
    assert.match(res.setCookie, /^autocore_admin=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/);
    const me = await client.get('/api/admin/me');
    assert.deepEqual([me.status, me.json], [200, res.json]);
  });

  test('credenciales incorrectas: 401 con el mismo mensaje para correo y contraseña', async () => {
    const client = createClient(server.baseUrl);
    const badPassword = await client.post('/api/admin/login', { email: admin.email, password: 'incorrecta' });
    const badEmail = await client.post('/api/admin/login', { email: 'otro@prueba.test', password: admin.password });
    assert.deepEqual([badPassword.status, badEmail.status], [401, 401]);
    assert.equal(badPassword.json.error, 'Credenciales incorrectas');
    assert.equal(badEmail.json.error, badPassword.json.error);
    assert.equal(badPassword.setCookie, undefined);
  });

  test('cuerpo inválido: 400', async () => {
    const client = createClient(server.baseUrl);
    assert.equal((await client.post('/api/admin/login', {})).status, 400);
    assert.equal((await client.post('/api/admin/login', { email: admin.email })).status, 400);
  });

  test('logout es idempotente: 204 y borra la cookie', async () => {
    const client = await loggedInClient();
    const out = await client.post('/api/admin/logout');
    assert.equal(out.status, 204);
    assert.match(out.setCookie, /Max-Age=0/);
    client.forgetCookie();
    assert.equal((await client.post('/api/admin/logout')).status, 204);
    assert.equal((await client.get('/api/admin/me')).status, 401);
  });

  test('una cookie con firma alterada no abre sesión', async () => {
    const client = await loggedInClient();
    const forged = client.cookieValue().slice(0, -3) + 'AAA';
    const res = await client.get('/api/admin/me', { headers: { Cookie: forged } });
    assert.equal(res.status, 401);
  });
});

describe('Rutas protegidas', () => {
  test('sin sesión todas responden 401 con el mensaje esperado', async () => {
    const client = createClient(server.baseUrl);
    for (const [method, url, body] of PROTECTED_ROUTES) {
      const res = await callRoute(client, method, url, body);
      assert.equal(res.status, 401, `${method} ${url}`);
      assert.equal(res.json.error, LOGIN_REQUIRED);
    }
  });

  test('con sesión las rutas de operación responden 200', async () => {
    const client = await loggedInClient();
    for (const url of ['/api/inventory/summary', '/api/orders', '/api/complaints', '/api/requisition/today', '/api/requisition/requests']) {
      assert.equal((await client.get(url)).status, 200, url);
    }
  });

  test('siguen públicas las lecturas del catálogo; comprar exige cuenta de cliente', async () => {
    const client = createClient(server.baseUrl);
    for (const url of ['/api/health', '/api/categories', '/api/vehicles', '/api/origins', '/api/parts', `/api/parts/${SKU}`]) {
      assert.equal((await client.get(url)).status, 200, url);
    }
    const anonymousOrder = await client.post('/api/orders', { ...ORDER_CONTACT, lines: [{ sku: 'AC-BRK-0177', quantity: 1 }] });
    assert.equal(anonymousOrder.status, 401);
    const { client: buyer } = await registerCustomer(server.baseUrl);
    const order = await buyer.post('/api/orders', { delivery: 'recogida', lines: [{ sku: 'AC-BRK-0177', quantity: 1 }] });
    assert.equal(order.status, 201);
  });

  test('un pedido con líneas nulas o de tipo incorrecto responde 400, no 500', async () => {
    const { client } = await registerCustomer(server.baseUrl);
    for (const lines of [[null], [42], ['AC-BRK-0142'], [{ sku: 7, quantity: 1 }], [{ sku: SKU, quantity: 1 }, null]]) {
      const res = await client.post('/api/orders', { ...ORDER_CONTACT, lines });
      assert.equal(res.status, 400, JSON.stringify(lines));
    }
  });

  test('todas las respuestas llevan cabeceras de seguridad', async () => {
    const res = await createClient(server.baseUrl).get('/api/health');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
  });

  test('defensa CSRF: un Origin de otro host recibe 403, el propio pasa', async () => {
    const client = await loggedInClient();
    const foreign = await client.post(`/api/parts/${SKU}/stock`, { delta: 1, reason: 'entrada' }, { headers: { Origin: 'https://malo.example' } });
    assert.equal(foreign.status, 403);
    const own = await client.post(`/api/parts/${SKU}/stock`, { delta: 1, reason: 'entrada' }, { headers: { Origin: server.baseUrl } });
    assert.equal(own.status, 200);
    const garbage = await client.post(`/api/parts/${SKU}/stock`, { delta: 1, reason: 'entrada' }, { headers: { Origin: 'null' } });
    assert.equal(garbage.status, 403);
    assert.equal((await createClient(server.baseUrl).post('/api/admin/login', {}, { headers: { Origin: 'https://malo.example' } })).status, 403);
  });
});

describe('Páginas del panel', () => {
  test('/favicon.ico responde 204 en vez de un 404 en la consola', async () => {
    const res = await createClient(server.baseUrl).get('/favicon.ico');
    assert.equal(res.status, 204);
  });

  test('/admin/ e /admin/index.html (y variantes) redirigen al login sin sesión', async () => {
    const client = createClient(server.baseUrl);
    const variants = ['/admin', '/admin/', '/admin/index.html', '/admin/index', '/ADMIN/INDEX.HTML', '/admin/%69ndex.html',
      '//admin//index.html', '/admin/./index.html', '/admin/x/../index.html', '/admin\\index.html'];
    for (const url of variants) {
      const res = await client.get(url, { redirect: 'manual' });
      assert.equal(res.status, 302, url);
      assert.equal(res.headers.get('location'), '/login.html', url);
    }
  });

  test('/login.html es pública; /admin/login.html redirige a ella y con sesión se sirve el panel', async () => {
    const anonymous = createClient(server.baseUrl);
    const login = await anonymous.get('/login.html', { redirect: 'manual' });
    assert.equal(login.status, 200);
    assert.match(login.text, /login/);
    for (const url of ['/admin/login.html', '/admin/login', '/ADMIN/Login.html']) {
      const legacy = await anonymous.get(url, { redirect: 'manual' });
      assert.equal(legacy.status, 302, url);
      assert.equal(legacy.headers.get('location'), '/login.html', url);
    }

    const client = await loggedInClient();
    for (const url of ['/admin/', '/admin/index.html']) {
      const panel = await client.get(url, { redirect: 'manual' });
      assert.equal(panel.status, 200, url);
      assert.match(panel.text, /panel/);
    }
  });

  test('la tienda sigue siendo pública', async () => {
    const res = await createClient(server.baseUrl).get('/', { redirect: 'manual' });
    assert.equal(res.status, 200);
  });
});

describe('Lectura pública y de administrador del catálogo', () => {
  test('sin sesión la vista de piezas no trae campos internos; con sesión sí', async () => {
    const anonymous = createClient(server.baseUrl);
    const list = await anonymous.get('/api/parts');
    const one = await anonymous.get(`/api/parts/${SKU}`);
    for (const part of [...list.json.items, one.json]) {
      for (const field of INTERNAL_FIELDS) assert.equal(field in part, false, `${field} en ${part.sku}`);
      assert.equal(typeof part.belowMinimum, 'boolean');
      assert.ok(part.price > 0 && part.name && part.oem && Array.isArray(part.statuses));
    }
    const admin = await loggedInClient();
    const full = (await admin.get(`/api/parts/${SKU}`)).json;
    for (const field of INTERNAL_FIELDS) assert.equal(field in full, true, field);
    const [first] = (await admin.get('/api/parts')).json.items;
    assert.equal(INTERNAL_FIELDS.every((field) => field in first), true);
  });

  test('la vista pública no revela "vendido" en statuses; la de administrador sí', async () => {
    const { client: buyer } = await registerCustomer(server.baseUrl);
    const sale = await buyer.post('/api/orders', { ...ORDER_CONTACT, lines: [{ sku: 'AC-BRK-0177', quantity: 1 }] });
    assert.equal(sale.status, 201);
    const publicStatuses = (await createClient(server.baseUrl).get('/api/parts/AC-BRK-0177')).json.statuses;
    assert.equal(publicStatuses.includes('vendido'), false);
    const listed = (await createClient(server.baseUrl).get('/api/parts')).json.items;
    assert.equal(listed.some((part) => part.statuses.includes('vendido')), false);
    const adminStatuses = (await (await loggedInClient()).get('/api/parts/AC-BRK-0177')).json.statuses;
    assert.equal(adminStatuses.includes('vendido'), true);
  });

  test('las consultas públicas no pueden inferir campos internos', async () => {
    const anonymous = createClient(server.baseUrl);
    for (const sort of ['cost', 'margin', 'stockValue', 'supplier']) {
      assert.equal((await anonymous.get(`/api/parts?sort=${sort}`)).status, 400, sort);
    }
    assert.equal((await anonymous.get('/api/parts?status=vendido')).status, 400);
    assert.equal((await anonymous.get('/api/parts?sort=price&dir=desc&status=almacen')).status, 200);
    assert.equal((await anonymous.get('/api/parts?q=Akebono')).json.total, 0, 'la búsqueda pública no mira el proveedor');
    const admin = await loggedInClient();
    assert.equal((await admin.get('/api/parts?sort=cost')).status, 200);
    assert.ok((await admin.get('/api/parts?q=Akebono')).json.total > 0);
  });
});

describe('expectedStock en la edición', () => {
  const part = {
    sku: 'ac-exp-1', oem: '1', name: 'Pieza esperada', category: 'Motor', brand: 'Toyota', models: ['Corolla'],
    condition: 'Nuevo', origin: 'Japón', stock: 10, minStock: 1, cost: 10, price: 20, supplier: 'Denso',
  };

  test('si el stock cambió responde 409 sin escribir; si coincide o no se envía, edita', async () => {
    const client = await loggedInClient();
    assert.equal((await client.post('/api/parts', part)).status, 201);
    await client.post('/api/parts/AC-EXP-1/stock', { delta: -3, reason: 'salida' });

    const stale = await client.put('/api/parts/AC-EXP-1', { ...part, name: 'Cambiado', expectedStock: 10 });
    assert.equal(stale.status, 409);
    assert.match(stale.json.error, /stock cambió/);
    const unchanged = (await client.get('/api/parts/AC-EXP-1')).json;
    assert.deepEqual([unchanged.stock, unchanged.name], [7, 'Pieza esperada']);

    assert.equal((await client.put('/api/parts/AC-EXP-1', { ...part, stock: 7, name: 'Bien', expectedStock: 7 })).status, 200);
    assert.equal((await client.put('/api/parts/AC-EXP-1', { name: 'Sin esperado' })).status, 200);
    assert.equal((await client.put('/api/parts/AC-EXP-1', { expectedStock: 'siete' })).status, 400);
  });
});

describe('Cierre de sesión y límite', () => {
  test('tras logout la cookie anterior deja de valer, aunque alguien la conserve', async () => {
    const client = await loggedInClient();
    const stolen = client.cookieValue();
    assert.equal((await client.post('/api/admin/logout')).status, 204);
    const replay = await createClient(server.baseUrl).get('/api/admin/me', { headers: { Cookie: stolen } });
    assert.equal(replay.status, 401);
    const relogin = await loggedInClient();
    assert.equal((await relogin.get('/api/admin/me')).status, 200);
  });

  test('el 429 trae Retry-After', async () => {
    const limited = await startTestServer({ admin: admin.config });
    try {
      const client = createClient(limited.baseUrl);
      for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) await client.post('/api/admin/login', { email: admin.email, password: 'mala' });
      const blocked = await client.post('/api/admin/login', { email: admin.email, password: 'mala' });
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    } finally {
      await limited.close();
    }
  });
});

describe('Stock, precio y movimientos por HTTP', () => {
  test('entrada, salida, 409 por stock negativo, precio y movimientos', async () => {
    const client = await loggedInClient();

    const entry = await client.post(`/api/parts/${SKU}/stock`, { delta: 10, reason: 'entrada', note: 'Compra' });
    assert.equal(entry.status, 200);
    assert.equal(entry.json.movement.stockAfter, entry.json.part.stock);
    assert.equal(entry.json.movement.actor, admin.email);
    const stockAfterEntry = entry.json.part.stock;

    const exit = await client.post(`/api/parts/${SKU}/stock`, { delta: -3, reason: 'salida' });
    assert.equal(exit.json.part.stock, stockAfterEntry - 3);

    const tooMuch = await client.post(`/api/parts/${SKU}/stock`, { delta: -9999, reason: 'salida' });
    assert.equal(tooMuch.status, 409);
    assert.equal((await client.get(`/api/parts/${SKU}`)).json.stock, stockAfterEntry - 3);

    assert.equal((await client.post(`/api/parts/${SKU}/stock`, { delta: 0, reason: 'ajuste' })).status, 400);
    assert.equal((await client.post('/api/parts/NO-EXISTE/stock', { delta: 1, reason: 'entrada' })).status, 404);

    const price = await client.patch(`/api/parts/${SKU}/price`, { price: 60 });
    assert.equal(price.status, 200);
    assert.equal(price.json.price, 60);
    assert.equal((await client.patch(`/api/parts/${SKU}/price`, { price: 1 })).status, 400);
    assert.equal((await client.patch(`/api/parts/${SKU}/price`, { price: 'mucho' })).status, 400);

    const movements = await client.get(`/api/movements?sku=${SKU}&limit=2`);
    assert.equal(movements.status, 200);
    assert.deepEqual(movements.json.map((m) => m.reason), ['salida', 'entrada']);
    assert.equal((await client.get('/api/movements?limit=0')).status, 400);
  });

  test('alta, edición y baja protegidas dejan sus movimientos', async () => {
    const client = await loggedInClient();
    const part = {
      sku: 'ac-http-1', oem: '1', name: 'Pieza HTTP', category: 'Motor', brand: 'Toyota', models: ['Corolla'],
      condition: 'Nuevo', origin: 'Japón', stock: 5, minStock: 1, cost: 10, price: 20, supplier: 'Denso',
    };
    assert.equal((await client.post('/api/parts', part)).status, 201);
    assert.equal((await client.put('/api/parts/AC-HTTP-1', { ...part, stock: 8 })).status, 200);
    assert.equal((await client.delete('/api/parts/AC-HTTP-1')).status, 204);
    const reasons = (await client.get('/api/movements?sku=AC-HTTP-1')).json.map((m) => [m.reason, m.delta]);
    assert.deepEqual(reasons, [['baja', -8], ['ajuste', 3], ['alta', 5]]);
  });
});

describe('Eventos en vivo (SSE)', () => {
  test('una conexión abierta recibe stock.changed, price.changed y los de una venta', async () => {
    const client = await loggedInClient();
    const stream = await openEventStream(server.baseUrl, { cookie: client.cookieValue() });
    try {
      assert.equal(stream.response.status, 200);
      assert.equal(stream.response.headers.get('content-type'), 'text/event-stream');
      assert.equal(stream.response.headers.get('cache-control'), 'no-cache');
      await stream.waitFor('retry: 3000');

      await client.post('/api/parts/AC-BRK-0177/stock', { delta: 4, reason: 'entrada' });
      await stream.waitFor('event: stock.changed\ndata: {"sku":"AC-BRK-0177"');

      await client.patch('/api/parts/AC-BRK-0177/price', { price: 130 });
      await stream.waitFor('event: price.changed\ndata: {"sku":"AC-BRK-0177","price":130,"previousPrice":119');

      await (await registerCustomer(server.baseUrl)).client.post('/api/orders', { ...ORDER_CONTACT, lines: [{ sku: 'AC-BRK-0177', quantity: 2 }] });
      const received = await stream.waitFor('"reason":"venta"');
      assert.ok(!/cost|margin/i.test(received), 'los eventos no incluyen costo ni margen');
      await stream.waitFor(': latido');
    } finally {
      stream.close();
    }
  });

  test('un alta y una baja emiten catalog.changed', async () => {
    const stream = await openEventStream(server.baseUrl);
    try {
      const client = await loggedInClient();
      const part = {
        sku: 'ac-sse-1', oem: '1', name: 'Pieza SSE', category: 'Motor', brand: 'Toyota', models: ['Corolla'],
        condition: 'Nuevo', origin: 'Japón', stock: 0, minStock: 1, cost: 10, price: 20, supplier: 'Denso',
      };
      await client.post('/api/parts', part);
      await stream.waitFor('"reason":"created","sku":"AC-SSE-1"');
      await client.delete('/api/parts/AC-SSE-1');
      await stream.waitFor('"reason":"removed","sku":"AC-SSE-1"');
    } finally {
      stream.close();
    }
  });

  test('es público, pero sin sesión stock.changed no trae delta ni reason', async () => {
    const stream = await openEventStream(server.baseUrl);
    try {
      assert.equal(stream.response.status, 200);
      const client = await loggedInClient();
      await client.post('/api/parts/AC-BRK-0177/stock', { delta: 1, reason: 'entrada' });
      const received = await stream.waitFor('event: stock.changed\ndata: {"sku":"AC-BRK-0177"');
      const data = JSON.parse(received.split('event: stock.changed\ndata: ')[1].split('\n')[0]);
      assert.deepEqual(Object.keys(data).sort(), ['at', 'belowMinimum', 'inTransit', 'sku', 'stock']);
    } finally {
      stream.close();
    }
  });
});

describe('Revocación de sesiones y SSE de administrador', () => {
  const STOCK_EVENT_PREFIX = 'event: stock.changed\ndata: ';
  const STOCK_EVENT = `${STOCK_EVENT_PREFIX}{"sku":"AC-BRK-0177"`;
  const stockPayloadIn = (received) => JSON.parse(received.split(STOCK_EVENT_PREFIX)[1].split('\n')[0]);

  test('tras logout la conexión admin se cierra y la reconexión ya no recibe delta ni reason', async () => {
    const leaving = await loggedInClient();
    const staying = await loggedInClient();
    const leavingStream = await openEventStream(server.baseUrl, { cookie: leaving.cookieValue() });
    const stayingStream = await openEventStream(server.baseUrl, { cookie: staying.cookieValue() });
    const staleCookie = leaving.cookieValue();
    try {
      await leavingStream.waitFor('retry: 3000');
      await stayingStream.waitFor('retry: 3000');
      assert.equal((await leaving.post('/api/admin/logout')).status, 204);
      assert.equal(await leavingStream.waitForClose(), true, 'el servidor cierra el flujo de la sesión revocada');

      const reconnected = await openEventStream(server.baseUrl, { cookie: staleCookie });
      try {
        await staying.post('/api/parts/AC-BRK-0177/stock', { delta: 1, reason: 'entrada' });
        const publicPayload = await reconnected.waitFor(STOCK_EVENT);
        assert.deepEqual(Object.keys(stockPayloadIn(publicPayload)).sort(), ['at', 'belowMinimum', 'inTransit', 'sku', 'stock'], 'la reconexión es pública');
        const adminPayload = await stayingStream.waitFor('"reason":"entrada"');
        assert.ok(adminPayload.includes('"delta":1'), 'otra sesión de administrador sigue recibiendo todo');
      } finally {
        reconnected.close();
      }
    } finally {
      leavingStream.close();
      stayingStream.close();
    }
  });

  test('una conexión admin cuya sesión caduca deja de recibir cargas de administrador', async () => {
    let now = Date.now();
    const timed = await startTestServer({ admin: admin.config, heartbeatMs: 30, clock: () => new Date(now) });
    try {
      const client = createClient(timed.baseUrl);
      await client.post('/api/admin/login', { email: admin.email, password: admin.password });
      const stream = await openEventStream(timed.baseUrl, { cookie: client.cookieValue() });
      try {
        await stream.waitFor('retry: 3000');
        now += SESSION_TTL_SECONDS * 1000;
        assert.equal(await stream.waitForClose(), true, 'al caducar, el siguiente latido cierra el flujo');
        assert.equal(stream.received().includes('delta'), false);
      } finally {
        stream.close();
      }
    } finally {
      await timed.close();
    }
  });

  test('un logout sobrevive a reiniciar el servidor si comparten REVOKED_FILE', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'autocore-revoked-'));
    const revokedFile = path.join(dir, 'revoked.json');
    const config = { ...admin.config, revokedFile };
    try {
      const first = await startTestServer({ admin: config });
      const loggedOut = createClient(first.baseUrl);
      const stillValid = createClient(first.baseUrl);
      for (const client of [loggedOut, stillValid]) await client.post('/api/admin/login', { email: admin.email, password: admin.password });
      const staleCookie = loggedOut.cookieValue();
      const validCookie = stillValid.cookieValue();
      await loggedOut.post('/api/admin/logout');
      await first.close();

      const persisted = readFileSync(revokedFile, 'utf8');
      assert.equal(persisted.includes(staleCookie.split('=')[1]), false, 'no se guarda el token');
      assert.equal(JSON.parse(persisted).revoked.length, 1);

      const second = await startTestServer({ admin: config });
      try {
        const probe = createClient(second.baseUrl);
        assert.equal((await probe.get('/api/admin/me', { headers: { Cookie: staleCookie } })).status, 401);
        assert.equal((await probe.get('/api/admin/me', { headers: { Cookie: validCookie } })).status, 200);
      } finally {
        await second.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
describe('Límite de intentos por HTTP', () => {
  test('el intento siguiente a 5 fallos recibe 429', async () => {
    const limited = await startTestServer({ admin: admin.config });
    try {
      const client = createClient(limited.baseUrl);
      for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
        assert.equal((await client.post('/api/admin/login', { email: admin.email, password: 'incorrecta' })).status, 401);
      }
      assert.equal((await client.post('/api/admin/login', { email: admin.email, password: 'incorrecta' })).status, 429);
      assert.equal((await client.post('/api/admin/login', { email: admin.email, password: admin.password })).status, 429);
    } finally {
      await limited.close();
    }
  });
});

describe('Administrador sin configurar', () => {
  test('login responde 503 con el mensaje y las rutas protegidas siguen cerradas', async () => {
    const bare = await startTestServer({});
    try {
      const client = createClient(bare.baseUrl);
      const res = await client.post('/api/admin/login', { email: 'a@b.test', password: 'cualquiera' });
      assert.equal(res.status, 503);
      assert.equal(res.json.error, 'Administrador no configurado: ejecuta npm run admin:setup');
      assert.equal((await client.get('/api/movements')).status, 401);
    } finally {
      await bare.close();
    }
  });
});
