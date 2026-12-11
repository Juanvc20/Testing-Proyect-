import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { formatMargin, marginPercent } from '../../client/js/admin/formatters.js';
import { mountNavigation } from '../../client/js/admin/navigation.js';

describe('Margen en vivo del panel (D-25)', () => {
  test('muestra el porcentaje cuando el precio es válido y cubre el costo', () => {
    assert.equal(formatMargin(50, 20), '60%');
    assert.equal(formatMargin(20, 20), '0%');
    assert.equal(marginPercent(50, 20), 60);
  });

  test('muestra «—» si el precio es menor que el costo o no es un número válido', () => {
    for (const price of [0.01, 5, 0, -3, NaN, Infinity, undefined]) {
      assert.equal(formatMargin(price, 20), '—', String(price));
    }
    assert.equal(formatMargin(0, 0), '—');
  });
});

describe('Cierre automático del menú del panel (D-22)', () => {
  const originals = {};
  let toggle;
  let keydownHandlers;
  let overlay;

  const setup = () => {
    const link = { dataset: { adminNav: 'inventario' }, setAttribute() {}, removeAttribute() {}, listeners: [], addEventListener(type, fn) { this.listeners.push(fn); } };
    toggle = { checked: true };
    const root = {
      querySelectorAll: () => [link],
      querySelector: (selector) => (selector === '[data-admin-menu-toggle]' ? toggle : null),
    };
    mountNavigation(root);
    return link;
  };

  beforeEach(() => {
    for (const key of ['window', 'document', 'location']) originals[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    keydownHandlers = [];
    overlay = false;
    Object.defineProperty(globalThis, 'location', { value: { hash: '' }, configurable: true });
    Object.defineProperty(globalThis, 'window', {
      value: { addEventListener() {}, matchMedia: (query) => ({ query, matches: overlay }) },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'document', {
      value: { addEventListener: (type, fn) => { if (type === 'keydown') keydownHandlers.push(fn); } },
      configurable: true,
    });
  });

  afterEach(() => {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  test('como superposición (≤ 64rem) cierra al pulsar un enlace y con Esc', () => {
    overlay = true;
    const link = setup();
    link.listeners[0]();
    assert.equal(toggle.checked, false);
    toggle.checked = true;
    keydownHandlers[0]({ key: 'Escape' });
    assert.equal(toggle.checked, false);
  });

  test('en escritorio ancho no toca la casilla "colapsado a mano"', () => {
    overlay = false;
    const link = setup();
    link.listeners[0]();
    assert.equal(toggle.checked, true);
    keydownHandlers[0]({ key: 'Escape' });
    assert.equal(toggle.checked, true);
  });

  test('consulta el corte de 64rem', () => {
    let asked = '';
    window.matchMedia = (query) => { asked = query; return { matches: true }; };
    const link = setup();
    link.listeners[0]();
    assert.equal(asked, '(max-width: 64rem)');
  });
});
