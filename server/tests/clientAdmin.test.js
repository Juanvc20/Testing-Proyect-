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

describe('Búsqueda de clientes del panel (Etapa 6)', () => {
  const customer = { name: 'Ximena Buscada', email: 'ximena@correo.test', phone: '+1 (829) 555-4321' };

  test('busca por nombre, correo o teléfono (solo dígitos incluidos), sin distinguir mayúsculas', async () => {
    const { matchesCustomerQuery } = await import('../../client/js/admin/customersView.js');
    for (const query of ['', 'ximena', 'XIMENA@CORREO', 'correo.test', '5554321', '829 555', '+1 (829)']) {
      assert.equal(matchesCustomerQuery(customer, query), true, query);
    }
    for (const query of ['otra', '9999', 'x@y']) assert.equal(matchesCustomerQuery(customer, query), false, query);
  });
});

describe('Redirección tras iniciar sesión (Etapa 6)', () => {
  test('?next= solo admite vistas de la tienda de la lista blanca; cualquier otra cosa se ignora', async () => {
    const { safeNextRoute, SHOP_NEXT_ROUTES } = await import('../../client/js/redirect.js');
    for (const route of SHOP_NEXT_ROUTES) assert.equal(safeNextRoute(`?next=${route}`), route);
    const hostile = ['https://malo.example', '//malo.example', '/admin/', 'admin', '../x', 'carrito/../../x', 'javascript:alert(1)',
      'CARRITO', 'carrito ', '%2F%2Fmalo.example', 'carrito&next=x', ''];
    for (const value of hostile) assert.equal(safeNextRoute(`?next=${encodeURIComponent(value)}`), null, value);
    assert.equal(safeNextRoute(''), null);
    assert.equal(safeNextRoute('?otro=carrito'), null);
  });

  test('el servidor manda: administración va a su redirect y nunca usa next; el cliente usa next solo si es válido', async () => {
    const { resolveRedirect } = await import('../../client/js/redirect.js');
    assert.equal(resolveRedirect({ kind: 'admin', redirect: '/admin/' }, '?next=carrito'), '/admin/');
    assert.equal(resolveRedirect({ kind: 'customer', redirect: '/' }, '?next=carrito'), '/#carrito');
    assert.equal(resolveRedirect({ kind: 'customer', redirect: '/' }, '?next=cuenta'), '/#cuenta');
    assert.equal(resolveRedirect({ kind: 'customer', redirect: '/' }, '?next=https://malo.example'), '/');
    assert.equal(resolveRedirect({ kind: 'customer', redirect: '/' }), '/');
    assert.equal(resolveRedirect({ kind: 'customer', redirect: 'https://malo.example' }, ''), '/', 'un redirect ajeno del servidor tampoco se sigue');
  });
});
