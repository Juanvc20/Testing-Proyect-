import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/services/passwordHasher.js';

export const seed = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8'));

const SESSION_COOKIES = ['autocore_admin', 'autocore_customer'];
const STREAM_TIMEOUT_MS = 3000;

/** Credenciales desechables, generadas en cada ejecución. */
export async function createTestAdmin() {
  const email = `admin-${randomBytes(4).toString('hex')}@prueba.test`;
  const password = randomBytes(12).toString('hex');
  return {
    email,
    password,
    config: {
      adminEmail: email,
      passwordHash: await hashPassword(password),
      sessionSecret: randomBytes(16).toString('hex'),
    },
  };
}

/** Carpeta de cliente temporal con la pantalla de acceso, el panel y la tienda (sin tocar client/). */
export function createFakeClientDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'autocore-client-'));
  mkdirSync(path.join(dir, 'admin'));
  writeFileSync(path.join(dir, 'admin', 'login.html'), '<h1>login antiguo</h1>');
  writeFileSync(path.join(dir, 'login.html'), '<h1>login</h1>');
  writeFileSync(path.join(dir, 'admin', 'index.html'), '<h1>panel</h1>');
  writeFileSync(path.join(dir, 'index.html'), '<h1>tienda</h1>');
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Levanta la app real en un puerto libre, con datos en memoria. */
/** Por defecto sin tope práctico de registros por IP (todas las pruebas comparten 127.0.0.1); `limits: {}` usa los reales. */
const TEST_LIMITS = Object.freeze({ registrations: 1000 });

export async function startTestServer({ admin, clientDir, heartbeatMs, clock, limits = TEST_LIMITS } = {}) {
  const store = new JsonStore({ initialData: seed });
  const app = createApp({ store, clientDir, admin, heartbeatMs, clock, limits });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    store,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

/** Cliente HTTP mínimo que recuerda las cookies de sesión (administrador y cliente) como un navegador. */
export function createClient(baseUrl) {
  const jar = new Map();
  let lastSetCookies = [];
  const cookieHeader = () => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  const call = async (method, url, { body, headers = {}, redirect = 'follow' } = {}) => {
    const response = await fetch(`${baseUrl}${url}`, {
      method,
      redirect,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(jar.size ? { Cookie: cookieHeader() } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const received = response.headers.getSetCookie().filter((c) => SESSION_COOKIES.some((name) => c.startsWith(`${name}=`)));
    for (const header of received) {
      const [name, value] = header.split(';')[0].split('=');
      if (value) jar.set(name, value);
      else jar.delete(name); // la cookie de cierre llega vacía: el navegador la borra
    }
    const [setCookie] = received;
    lastSetCookies = received;
    const text = await response.text();
    return { status: response.status, headers: response.headers, setCookie, setCookies: received, text, json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null };
  };
  return {
    get: (url, options) => call('GET', url, options),
    post: (url, body, options) => call('POST', url, { ...options, body }),
    put: (url, body, options) => call('PUT', url, { ...options, body }),
    patch: (url, body, options) => call('PATCH', url, { ...options, body }),
    delete: (url, options) => call('DELETE', url, options),
    forgetCookie: () => { jar.clear(); },
    cookieValue: cookieHeader,
    /** Valor de una sola cookie (p. ej. para copiarla con otro nombre en una prueba de escalada). */
    cookie: (name) => jar.get(name) ?? null,
    setRawCookie: (name, value) => { jar.set(name, value); },
    allSetCookies: () => lastSetCookies,
  };
}

/** Abre GET /api/events y permite esperar a que llegue cierto texto. */
export async function openEventStream(baseUrl, { cookie = '' } = {}) {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/events`, {
    signal: controller.signal,
    headers: cookie ? { Cookie: cookie } : {},
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = '';

  const waitFor = async (text) => {
    const deadline = Date.now() + STREAM_TIMEOUT_MS;
    while (!received.includes(text)) {
      if (Date.now() > deadline) throw new Error(`No llegó "${text}" por SSE. Recibido: ${received}`);
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((resolve) => setTimeout(() => resolve({ value: undefined, done: false }), deadline - Date.now())),
      ]);
      if (done) throw new Error(`El flujo SSE se cerró antes de recibir "${text}"`);
      if (value) received += decoder.decode(value, { stream: true });
    }
    return received;
  };

  /** Espera a que el servidor cierre el flujo. Devuelve 	rue si se cerró dentro del plazo. */
  const waitForClose = async () => {
    const deadline = Date.now() + STREAM_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((resolve) => setTimeout(() => resolve({ value: undefined, done: false }), deadline - Date.now())),
      ]);
      if (done) return true;
      if (value) received += decoder.decode(value, { stream: true });
    }
    return false;
  };

  return {
    response,
    waitFor,
    waitForClose,
    received: () => received,
    close: () => controller.abort(),
  };
}

/** Datos de contacto y entrega válidos para los pedidos de prueba. */
export const ORDER_CONTACT = Object.freeze({ customer: 'Cliente de prueba', phone: '809-555-0100', delivery: 'recogida' });

let registrations = 0;

/** Datos de registro válidos y únicos para una cuenta de cliente de prueba. */
export function customerData(overrides = {}) {
  registrations += 1;
  const tag = `${registrations}${randomBytes(2).toString('hex')}`;
  return {
    name: `Cliente ${tag}`, email: `cliente${tag}@prueba.test`, phone: '809-555-0100', password: `${randomBytes(9).toString('hex')}Aa1`, ...overrides,
  };
}

/** Crea una cuenta de cliente por HTTP (queda con la sesión iniciada en un cliente nuevo). Devuelve { client, data, profile }. */
export async function registerCustomer(baseUrl, overrides = {}) {
  const client = createClient(baseUrl);
  const data = customerData(overrides);
  const res = await client.post('/api/auth/register', data);
  if (res.status !== 201) throw new Error(`No se pudo registrar al cliente de prueba (${res.status}): ${res.text}`);
  return { client, data, profile: res.json.profile };
}
