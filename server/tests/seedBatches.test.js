import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { JsonStore } from '../src/repositories/jsonStore.js';
import { PostgresStore } from '../src/repositories/postgresStore.js';
import { createRepositories } from '../src/repositories/index.js';
import { planVehicleBatches } from '../src/repositories/seedBatches.js';
import { seed } from './testKit.js';

const SEED_FILE = new URL('../data/seed.json', import.meta.url);
const BATCH_ID = '2026-12-lote-2';
const ORIGINALS = seed.usedVehicles.slice(0, 6);
const NEW_SKUS = seed.meta.vehicleBatches[BATCH_ID];
const ALL_SKUS = seed.usedVehicles.map((vehicle) => vehicle.sku);

/** Una base «de producción» anterior al lote: los 6 vehículos originales y su contador. */
const oldDatabase = () => ({
  meta: { counters: { PD: 10, VH: 6 } },
  parts: [{ sku: 'X-1', name: 'Pieza propia' }], orders: [], complaints: [], requests: [], movements: [],
  usedVehicles: structuredClone(ORIGINALS),
});

describe('El seed trae los 8 vehículos nuevos', () => {
  test('14 vehículos con el formato de los anteriores y el lote declarado en meta', () => {
    assert.equal(seed.usedVehicles.length, 14);
    assert.deepEqual(NEW_SKUS, ALL_SKUS.slice(6));
    assert.equal(seed.meta.counters.VH, 14);
    const expected = [
      ['Hyundai', 'Elantra', 2018], ['Kia', 'Sportage', 2016], ['Mazda', 'CX-5', 2017], ['Mercedes-Benz', 'Clase C', 2015],
      ['Volkswagen', 'Jetta', 2016], ['Jeep', 'Wrangler', 2014], ['Dodge', 'Ram 1500', 2013], ['Mitsubishi', 'Outlander', 2015],
    ];
    assert.deepEqual(seed.usedVehicles.slice(6).map((v) => [v.brand, v.model, v.year]), expected);
    for (const vehicle of seed.usedVehicles) {
      assert.deepEqual(Object.keys(vehicle), Object.keys(ORIGINALS[0]));
      assert.ok(Number.isInteger(vehicle.mileage) && vehicle.price > 0 && vehicle.description.length > 20);
      assert.ok(vehicle.createdAt <= '2026-12-17T00:00:00.000Z' && vehicle.createdAt === vehicle.updatedAt);
    }
    const newOnes = seed.usedVehicles.slice(6);
    assert.equal(newOnes.filter((v) => v.status === 'reservado').length, 1);
    assert.ok(newOnes.every((v) => v.status !== 'vendido'));
  });
});

describe('planVehicleBatches (puro)', () => {
  const vehicles = structuredClone(ORIGINALS);

  test('añade solo los sku que faltan, sube el contador y marca el lote; no modifica sus argumentos', () => {
    const frozen = Object.freeze(vehicles.map(Object.freeze));
    const plan = planVehicleBatches({ vehicles: frozen, counters: { VH: 6 }, applied: [], seed });
    assert.deepEqual(plan.toAdd.map((v) => v.sku), NEW_SKUS);
    assert.equal(plan.counters.VH, 14);
    assert.deepEqual(plan.applied, [BATCH_ID]);
    assert.notEqual(plan.toAdd[0], seed.usedVehicles[6], 'son copias');
  });

  test('no repite un sku existente y no baja un contador mayor', () => {
    const own = [...vehicles, { ...seed.usedVehicles[6], model: 'Propio del dueño' }];
    const plan = planVehicleBatches({ vehicles: own, counters: { VH: 20 }, applied: [], seed });
    assert.deepEqual(plan.toAdd.map((v) => v.sku), NEW_SKUS.slice(1));
    assert.equal(plan.counters.VH, 20);
  });

  test('con el lote ya aplicado o sin lotes en el seed no hace nada', () => {
    assert.equal(planVehicleBatches({ vehicles, counters: {}, applied: [BATCH_ID], seed }), null);
    assert.equal(planVehicleBatches({ vehicles, counters: {}, applied: [], seed: { usedVehicles: [] } }), null);
    assert.equal(planVehicleBatches({ vehicles, counters: {}, applied: [], seed: null }), null);
  });
});

describe('Migración del lote en JsonStore', () => {
  let dir;
  before(() => { dir = mkdtempSync(path.join(tmpdir(), 'autocore-batch-')); });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('una base de 6 queda con 14, conserva lo suyo, sube el contador y deja el marcador', async () => {
    const file = path.join(dir, 'old.json');
    writeFileSync(file, JSON.stringify(oldDatabase()));
    const store = await new JsonStore({ filePath: file }).load({ seedFile: SEED_FILE });
    assert.deepEqual(store.collection('usedVehicles').map((v) => v.sku), ALL_SKUS);
    assert.deepEqual(store.collection('parts'), [{ sku: 'X-1', name: 'Pieza propia' }]);
    assert.equal(store.nextId('VH'), 'VH-0015');
    assert.equal(store.nextId('PD'), 'PD-0011');
    const persisted = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(persisted.usedVehicles.length, 14);
    assert.deepEqual(persisted.meta.seedVehicleBatches, [BATCH_ID]);
  });

  test('un vehículo borrado después no vuelve en el siguiente arranque, ni los demás se duplican', async () => {
    const file = path.join(dir, 'deleted.json');
    writeFileSync(file, JSON.stringify(oldDatabase()));
    const first = await new JsonStore({ filePath: file }).load({ seedFile: SEED_FILE });
    await createRepositories(first).usedVehicles.remove('VH-0010');
    await createRepositories(first).usedVehicles.remove('VH-0001');

    const second = await new JsonStore({ filePath: file }).load({ seedFile: SEED_FILE });
    const skus = second.collection('usedVehicles').map((v) => v.sku);
    assert.equal(skus.length, 12);
    assert.equal(skus.includes('VH-0010'), false);
    assert.equal(skus.includes('VH-0001'), false);
    assert.equal(new Set(skus).size, skus.length);
    assert.equal(second.nextId('VH'), 'VH-0015', 'el contador no retrocede');
  });

  test('un vehículo propio del Dueño con el mismo sku se respeta', async () => {
    const file = path.join(dir, 'own.json');
    const db = oldDatabase();
    db.usedVehicles.push({ ...seed.usedVehicles[6], brand: 'Propio', model: 'Del dueño' });
    db.meta.counters.VH = 7;
    writeFileSync(file, JSON.stringify(db));
    const store = await new JsonStore({ filePath: file }).load({ seedFile: SEED_FILE });
    assert.equal(store.collection('usedVehicles').length, 14);
    assert.equal(store.collection('usedVehicles').find((v) => v.sku === 'VH-0007').brand, 'Propio');
  });

  test('una base nueva (sin archivo) nace con los 14 y marcada: borrar y reiniciar no revive nada', async () => {
    const file = path.join(dir, 'fresh.json');
    const first = await new JsonStore({ filePath: file }).load({ seedFile: SEED_FILE });
    assert.equal(first.collection('usedVehicles').length, 14);
    await createRepositories(first).usedVehicles.remove('VH-0014');
    const second = await new JsonStore({ filePath: file }).load({ seedFile: SEED_FILE });
    assert.equal(second.collection('usedVehicles').length, 13);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).meta.seedVehicleBatches, [BATCH_ID]);
  });
});

describe('Migración del lote en PostgresStore (PGlite)', () => {
  const database = (shared) => ({
    shared,
    query: (text, params) => shared.query(text, params),
    transaction: (fn) => shared.transaction((tx) => fn(tx)),
    async acquireLock() {},
    async close() {},
  });
  const open = async (shared, options = {}) => new PostgresStore({ db: database(shared) }).load({ seedFile: SEED_FILE, ...options });

  /** Simula producción: una base PostgreSQL ya inicializada solo con los 6 originales. */
  const productionWithSix = async () => {
    const shared = new PGlite();
    const dir = mkdtempSync(path.join(tmpdir(), 'ac-pg-batch-'));
    try {
      const legacy = path.join(dir, 'db.json');
      writeFileSync(legacy, JSON.stringify(oldDatabase()));
      const imported = await new PostgresStore({ db: database(shared) }).load({ seedFile: null, importFile: legacy });
      assert.equal(imported.collection('usedVehicles').length, 6, 'punto de partida: los 6 originales sin lote');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return shared;
  };

  test('una base de 6 pasa a 14 al arrancar con el seed nuevo, con contador y marcador guardados', async () => {
    const shared = await productionWithSix();
    const store = await open(shared);
    assert.deepEqual(store.collection('usedVehicles').map((v) => v.sku), ALL_SKUS);
    assert.equal(store.nextId('VH'), 'VH-0015');
    const { rows } = await shared.query("SELECT value FROM meta WHERE name = 'seedVehicleBatches'");
    assert.deepEqual(rows[0].value, [BATCH_ID]);
    const count = await shared.query("SELECT count(*)::int AS n FROM documents WHERE collection = 'usedVehicles'");
    assert.equal(count.rows[0].n, 14);
  });

  test('un vehículo borrado después no vuelve al reiniciar', async () => {
    const shared = await productionWithSix();
    const first = await open(shared);
    await createRepositories(first).usedVehicles.remove('VH-0012');
    const second = await open(shared);
    assert.equal(second.collection('usedVehicles').length, 13);
    assert.equal(second.collection('usedVehicles').some((v) => v.sku === 'VH-0012'), false);
    assert.equal(second.nextId('VH'), 'VH-0015');
    const third = await open(shared);
    assert.equal(third.collection('usedVehicles').length, 13);
  });

  test('una base nueva sembrada desde cero queda marcada y no revive los borrados', async () => {
    const shared = new PGlite();
    const first = await open(shared);
    assert.equal(first.collection('usedVehicles').length, 14);
    await createRepositories(first).usedVehicles.remove('VH-0009');
    const second = await open(shared);
    assert.equal(second.collection('usedVehicles').length, 13);
  });
});
