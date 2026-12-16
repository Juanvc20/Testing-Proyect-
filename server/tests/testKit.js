import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/services/passwordHasher.js';

export const seed = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8'));

const SESSION_COOKIE = 'autocore_admin';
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

/** Carpeta de cliente temporal con las dos páginas del panel (sin tocar client/). */
export function createFakeClientDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'autocore-client-'));
  mkdirSync(path.join(dir, 'admin'));
  writeFileSync(path.join(dir, 'admin', 'login.html'), '<h1>login</h1>');
  writeFileSync(path.join(dir, 'admin', 'index.html'), '<h1>panel</h1>');
  writeFileSync(path.join(dir, 'index.html'), '<h1>tienda</h1>');
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Levanta la app real en un puerto libre, con datos en memoria. */
export async function startTestServer({ admin, clientDir, heartbeatMs, clock } = {}) {
  const store = new JsonStore({ initialData: seed });
  const app = createApp({ store, clientDir, admin, heartbeatMs, clock });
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

/** Cliente HTTP mínimo que recuerda la cookie de sesión. */
export function createClient(baseUrl) {
  let cookie = '';
  const call = async (method, url, { body, headers = {}, redirect = 'follow' } = {}) => {
    const response = await fetch(`${baseUrl}${url}`, {
      method,
      redirect,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await response.text();
    return { status: response.status, headers: response.headers, setCookie, text, json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null };
  };
  return {
    get: (url, options) => call('GET', url, options),
    post: (url, body, options) => call('POST', url, { ...options, body }),
    put: (url, body, options) => call('PUT', url, { ...options, body }),
    patch: (url, body, options) => call('PATCH', url, { ...options, body }),
    delete: (url, options) => call('DELETE', url, options),
    forgetCookie: () => { cookie = ''; },
    cookieValue: () => cookie,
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
