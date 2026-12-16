import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PostgresStore } from '../src/repositories/postgresStore.js';
import { createRepositories } from '../src/repositories/index.js';
import { createServices, createApp } from '../src/app.js';
import { seed, ORDER_CONTACT } from './testKit.js';

const SEED_FILE = new URL('../data/seed.json', import.meta.url);

/**
 * Adaptador con la misma interfaz que createPostgresDatabase, sobre PGlite
 * (PostgreSQL real que corre dentro del proceso). `shared` permite "reiniciar" la app sobre los mismos datos.
 */
function pgliteDatabase(shared = new PGlite()) {
  return {
    shared,
    query: (text, params) => shared.query(text, params),
    transaction: (fn) => shared.transaction((tx) => fn(tx)),
    async acquireLock(key) {
      const { rows } = await shared.query('SELECT pg_try_advisory_lock($1) AS locked', [key]);
      if (!rows[0].locked) throw new Error('cerrojo ocupado');
    },
    async close() {},
  };
}

async function openStore(shared, options = {}) {
  const db = pgliteDatabase(shared);
  const store = await new PostgresStore({ db }).load({ seedFile: SEED_FILE, ...options });
  return { store, db };
}

describe('PostgresStore', () => {
  test('la primera vez siembra todas las colecciones y los contadores desde el seed', async () => {
    const { store } = await openStore();
    assert.equal(store.collection('parts').length, seed.parts.length);
    assert.equal(store.collection('usedVehicles').length, seed.usedVehicles.length);
    assert.deepEqual(store.collection('movements'), []);
    assert.equal(store.nextId('PD'), `PD-${String(seed.meta.counters.PD + 1).padStart(4, '0')}`);
  });

  test('lo guardado sobrevive a un reinicio y conserva el orden', async () => {
    const first = await openStore();
    const repos = createRepositories(first.store);
    const created = await repos.complaints.create({ detail: 'prueba', status: 'Abierta' });
    await repos.parts.update(seed.parts[0].sku, { stock: 3 });
    await repos.usedVehicles.remove(seed.usedVehicles[0].sku);

    const second = await openStore(first.db.shared);
    const reborn = createRepositories(second.store);
    assert.equal(reborn.parts.getById(seed.parts[0].sku).stock, 3);
    assert.equal(reborn.complaints.getById(created.id).detail, 'prueba');
    assert.equal(reborn.usedVehicles.exists(seed.usedVehicles[0].sku), false);
    assert.deepEqual(reborn.parts.findAll().map((p) => p.sku), seed.parts.map((p) => p.sku), 'mismo orden que el original');
    assert.equal(reborn.complaints.findAll().at(-1).id, created.id, 'lo nuevo queda al final');
    assert.equal(second.store.nextId('QJ'), `QJ-${String(seed.meta.counters.QJ + 2).padStart(4, '0')}`, 'el contador continúa');
  });

  test('no vuelve a sembrar una colección que ya se inicializó, aunque esté vacía', async () => {
    const first = await openStore();
    const repos = createRepositories(first.store);
    for (const { sku } of repos.usedVehicles.findAll()) await repos.usedVehicles.remove(sku);
    const second = await openStore(first.db.shared);
    assert.deepEqual(second.store.collection('usedVehicles'), []);
  });

  test('si el guardado falla, la memoria vuelve al estado anterior', async () => {
    const { store, db } = await openStore();
    const repos = createRepositories(store);
    const before = repos.parts.getById(seed.parts[0].sku).stock;
    const realTransaction = db.transaction;
    db.transaction = async () => { throw new Error('base caída'); };
    await assert.rejects(repos.parts.update(seed.parts[0].sku, { stock: before + 100 }), /base caída/);
    db.transaction = realTransaction;
    assert.equal(repos.parts.getById(seed.parts[0].sku).stock, before);
    await repos.parts.update(seed.parts[0].sku, { stock: before + 1 });
    assert.equal(repos.parts.getById(seed.parts[0].sku).stock, before + 1, 'sigue funcionando tras el fallo');
  });

  test('un mutator que lanza no guarda nada, ni siquiera los contadores', async () => {
    const { store, db } = await openStore();
    await assert.rejects(store.transaction(() => { store.nextId('ZZ'); throw new Error('falla'); }), /falla/);
    const reborn = await openStore(db.shared);
    assert.equal(reborn.store.nextId('ZZ'), 'ZZ-0001');
  });

  test('las transacciones simultáneas no se pisan', async () => {
    const { store } = await openStore();
    const repos = createRepositories(store);
    const sku = seed.parts[0].sku;
    const start = repos.parts.getById(sku).stock;
    await Promise.all(Array.from({ length: 10 }, () => repos.parts.transaction(async () => {
      const current = repos.parts.getById(sku).stock;
      await new Promise((resolve) => setTimeout(resolve, 1));
      await repos.parts.update(sku, { stock: current + 1 });
    })));
    assert.equal(repos.parts.getById(sku).stock, start + 10);
  });

  test('importa un db.json anterior en lugar del seed, y completa lo que le falta desde el seed', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ac-pg-'));
    try {
      const legacy = path.join(dir, 'db.json');
      const oldPart = { ...seed.parts[0], stock: 77 };
      writeFileSync(legacy, JSON.stringify({ meta: { counters: { PD: 500 } }, parts: [oldPart], orders: [], complaints: [], requests: [] }));
      const { store } = await openStore(undefined, { importFile: legacy });
      assert.deepEqual(store.collection('parts'), [oldPart], 'usa los datos del archivo, no el seed');
      assert.equal(store.collection('usedVehicles').length, seed.usedVehicles.length, 'lo que el archivo no tenía se toma del seed');
      assert.equal(store.nextId('PD'), 'PD-0501', 'el contador del archivo se respeta');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('los servicios funcionan igual sobre PostgreSQL: una compra deja pedido, stock y movimiento guardados', async () => {
    const first = await openStore();
    const services = createServices(first.store, {});
    const part = seed.parts.find((p) => p.stock >= 2);
    const order = await services.orders.placeOrder({ ...ORDER_CONTACT, lines: [{ sku: part.sku, quantity: 2 }] });

    const second = await openStore(first.db.shared);
    const repos = createRepositories(second.store);
    assert.equal(repos.parts.getById(part.sku).stock, part.stock - 2);
    assert.equal(repos.orders.getById(order.id).id, order.id);
    assert.ok(repos.movements.findAll().some((m) => m.sku === part.sku), 'el movimiento de venta quedó guardado');
  });

  test('la aplicación completa arranca sobre PostgreSQL y responde la API pública', async () => {
    const { store } = await openStore();
    const app = createApp({ store, clientDir: path.join(tmpdir()), admin: {} });
    const server = app.listen(0);
    try {
      const { port } = server.address();
      const response = await fetch(`http://localhost:${port}/api/used-vehicles`);
      assert.equal(response.status, 200);
      const vehicles = await response.json();
      assert.ok((vehicles.items ?? vehicles).length > 0);
    } finally {
      server.close();
    }
  });
});
