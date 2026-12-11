import { Router } from 'express';
import { asyncHandler as h } from './middleware/errors.js';
import { createEventStreamHandler } from './sse.js';
import {
  authController, catalogController, inventoryController, stockController, orderController,
  requisitionController, complaintController,
} from './controllers.js';

/**
 * Define la API REST. Solo enrutamiento: la lógica vive en los servicios.
 * `session.requireAdmin` marca las rutas que exigen sesión de administrador.
 */
export function createApiRouter(services, { requireAdmin, heartbeatMs } = {}) {
  const api = Router();
  const auth = authController(services.auth);
  const catalog = catalogController(services.catalog);
  const inventory = inventoryController(services.inventory);
  const stock = stockController(services.stock);
  const orders = orderController(services.orders);
  const requisition = requisitionController(services.requisition);
  const complaints = complaintController(services.complaints);

  api.get('/health', (req, res) => res.json({ ok: true }));

  api.post('/admin/login', h(auth.login));
  api.post('/admin/logout', h(auth.logout));
  api.get('/admin/me', requireAdmin, auth.me);

  api.get('/events', createEventStreamHandler(services.events, { heartbeatMs, auth: services.auth }));

  api.get('/categories', h(catalog.categories));
  api.get('/vehicles', h(catalog.vehicles));
  api.get('/origins', h(catalog.origins));

  api.get('/parts', h(catalog.list));
  api.get('/parts/:sku', h(catalog.get));
  api.post('/parts', requireAdmin, h(inventory.create));
  api.put('/parts/:sku', requireAdmin, h(inventory.update));
  api.delete('/parts/:sku', requireAdmin, h(inventory.remove));
  api.post('/parts/:sku/stock', requireAdmin, h(stock.adjust));
  api.patch('/parts/:sku/price', requireAdmin, h(stock.changePrice));

  api.get('/movements', requireAdmin, h(stock.movements));

  api.get('/inventory/summary', requireAdmin, h(inventory.summary));

  api.get('/orders', requireAdmin, h(orders.list));
  api.get('/orders/:id', requireAdmin, h(orders.get));
  api.post('/orders', h(orders.create));

  api.get('/requisition/today', requireAdmin, h(requisition.today));
  api.get('/requisition/requests', requireAdmin, h(requisition.listRequests));
  api.post('/requisition/requests', requireAdmin, h(requisition.createRequest));
  api.patch('/requisition/requests/:id', requireAdmin, h(requisition.updateRequest));

  api.get('/complaints', requireAdmin, h(complaints.list));
  api.post('/complaints', requireAdmin, h(complaints.create));
  api.patch('/complaints/:id', requireAdmin, h(complaints.update));

  return api;
}
