import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { partImage, vehicleImage } from '../../client/js/images.js';

const ROOT = new URL('../../client/', import.meta.url);
const SEED = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8'));
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const isPng = (src) => {
  const file = new URL(src, ROOT);
  return existsSync(file) && readFileSync(file).subarray(0, 8).equals(PNG_SIGNATURE);
};

describe('Imágenes de piezas y vehículos', () => {
  test('cada categoría del catálogo tiene su PNG', () => {
    const categories = new Set(SEED.parts.map((part) => part.category));
    for (const category of categories) {
      const image = partImage(category);
      assert.ok(image, `falta imagen para ${category}`);
      assert.ok(isPng(image.src), `${image.src} no es un PNG válido`);
    }
  });

  test('cada vehículo usado del ejemplo tiene su PNG con texto alternativo', () => {
    for (const vehicle of SEED.usedVehicles) {
      const image = vehicleImage(vehicle);
      assert.ok(image, `falta imagen para ${vehicle.brand} ${vehicle.model}`);
      assert.ok(isPng(image.src), `${image.src} no es un PNG válido`);
      assert.match(image.alt, new RegExp(`${vehicle.brand} ${vehicle.model} ${vehicle.year}`));
    }
  });

  test('una categoría o un modelo sin ilustración no devuelve imagen (la tarjeta queda como antes)', () => {
    assert.equal(partImage('Categoría nueva'), null);
    assert.equal(vehicleImage({ brand: 'Kia', model: 'Rio', year: 2020 }), null);
  });

  test('la hoja de estilos de imágenes está enlazada en la tienda', () => {
    assert.match(readFileSync(new URL('index.html', ROOT), 'utf8'), /css\/images\.css/);
  });
});
