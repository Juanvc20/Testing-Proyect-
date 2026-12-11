import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { EventBus } from '../src/services/eventBus.js';
import { createEventStreamHandler } from '../src/http/sse.js';

describe('Bus de eventos', () => {
  test('entrega cada evento a todos los oyentes con su tipo y carga', () => {
    const bus = new EventBus();
    const a = [];
    const b = [];
    bus.subscribe((e) => a.push(e));
    bus.subscribe((e) => b.push(e));
    bus.emit('stock.changed', { sku: 'X' });
    assert.deepEqual(a, [{ type: 'stock.changed', payload: { sku: 'X' } }]);
    assert.deepEqual(b, a);
  });

  test('darse de baja detiene la entrega y libera al oyente', () => {
    const bus = new EventBus();
    const received = [];
    const unsubscribe = bus.subscribe((e) => received.push(e));
    assert.equal(bus.listenerCount, 1);
    unsubscribe();
    bus.emit('price.changed', {});
    assert.equal(received.length, 0);
    assert.equal(bus.listenerCount, 0);
  });

  test('un oyente que falla no impide que los demás reciban el evento', (t) => {
    t.mock.method(console, 'error', () => {});
    const bus = new EventBus();
    const received = [];
    bus.subscribe(() => { throw new Error('fallo'); });
    bus.subscribe((e) => received.push(e.type));
    bus.emit('catalog.changed', {});
    assert.deepEqual(received, ['catalog.changed']);
    assert.equal(console.error.mock.callCount(), 1);
  });

  test('valida el oyente y el tipo', () => {
    const bus = new EventBus();
    assert.throws(() => bus.subscribe('no soy función'), TypeError);
    assert.throws(() => bus.emit('', {}), TypeError);
  });
});

describe('Manejador SSE', () => {
  const fakeConnection = () => {
    const req = new EventEmitter();
    const chunks = [];
    const res = { head: null, flushed: false };
    res.writeHead = (status, headers) => { res.head = { status, headers }; };
    res.write = (chunk) => { chunks.push(chunk); return true; };
    res.flushHeaders = () => { res.flushed = true; };
    return { req, res, chunks };
  };

  test('envía cabeceras de flujo, retry y eventos con el formato event/data', () => {
    const bus = new EventBus();
    const { req, res, chunks } = fakeConnection();
    createEventStreamHandler(bus, { heartbeatMs: 60_000 })(req, res);
    bus.emit('stock.changed', { sku: 'A', stock: 3 });
    assert.equal(res.head.status, 200);
    assert.equal(res.head.headers['Content-Type'], 'text/event-stream');
    assert.equal(res.head.headers['Cache-Control'], 'no-cache');
    assert.equal(res.head.headers.Connection, 'keep-alive');
    assert.equal(chunks[0], 'retry: 3000\n\n');
    assert.equal(chunks[1], 'event: stock.changed\ndata: {"sku":"A","stock":3}\n\n');
    req.emit('close');
  });

  test('manda latidos periódicos y limpia todo al cerrar la conexión', async () => {
    const bus = new EventBus();
    const { req, res, chunks } = fakeConnection();
    createEventStreamHandler(bus, { heartbeatMs: 10 })(req, res);
    await new Promise((resolve) => setTimeout(resolve, 45));
    const beats = chunks.filter((c) => c.startsWith(':')).length;
    assert.ok(beats >= 2, `se esperaban latidos, hubo ${beats}`);
    assert.equal(bus.listenerCount, 1);

    req.emit('close');
    const afterClose = chunks.length;
    bus.emit('price.changed', {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(chunks.length, afterClose, 'tras cerrar no se escribe nada más');
    assert.equal(bus.listenerCount, 0);
  });
});
