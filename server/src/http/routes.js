import { Router } from 'express';
import { asyncHandler as h } from './middleware/errors.js';
import { createEventStreamHandler } from './sse.js';
import {
  authController, catalogController, inventoryController, stockController, orderController,
  requisitionController, complaintController, usedVehicleController, userController,
  customerAccountController, customerStaffController, vehicleRequestController,
} from './controllers.js';
import { createAccessGuards } from './middleware/access.js';

/**
 * Define la API REST. Solo enrutamiento: la lógica vive en los servicios.
 * Cada ruta declara su política de acceso con un guardia (`guard.public|session|staff|owner`, ver
 * middleware/access.js). Sin política explícita, una prueba falla.
 */
export function createApiRouter(services, { heartbeatMs } = {}) {
  const api = Router();
  const guard = createAccessGuards();
  const auth = authController(services.auth, services.customers);
  const account = customerAccountController(services.auth, services.customers, services.orders);
  const customerStaff = customerStaffController(services.customers);
  const catalog = catalogController(services.catalog);
  const inventory = inventoryController(services.inventory);
  const stock = stockController(services.stock);
  const orders = orderController(services.orders);
  const requisition = requisitionController(services.requisition);
  const complaints = complaintController(services.complaints);
  const usedVehicles = usedVehicleController(services.usedVehicles);
  const users = userController(services.users);
  const vehicleRequests = vehicleRequestController(services.vehicleRequests);

  api.get('/health', guard.public, (req, res) => res.json({ ok: true }));

  // Etapa 6: un solo inicio de sesión para clientes y administración (los endpoints /admin/* siguen funcionando).
  api.post('/auth/login', guard.public, h(auth.signIn));
  api.post('/auth/register', guard.public, h(auth.register));
  api.post('/auth/logout', guard.public, h(auth.signOut));
  api.get('/auth/me', guard.public, auth.session);

  api.post('/admin/login', guard.public, h(auth.login));
  api.post('/admin/logout', guard.public, h(auth.logout));
  api.get('/admin/me', guard.session, auth.me);
  api.post('/admin/password', guard.session, h(auth.changePassword));

  api.get('/events', guard.public, createEventStreamHandler(services.events, { heartbeatMs, auth: services.auth }));

  api.get('/categories', guard.public, h(catalog.categories));
  api.get('/vehicles', guard.public, h(catalog.vehicles));
  api.get('/origins', guard.public, h(catalog.origins));

  api.get('/parts', guard.public, h(catalog.list));
  api.get('/parts/:sku', guard.public, h(catalog.get));
  api.post('/parts', guard.owner, h(inventory.create));
  api.put('/parts/:sku', guard.owner, h(inventory.update));
  api.delete('/parts/:sku', guard.owner, h(inventory.remove));
  api.post('/parts/:sku/stock', guard.owner, h(stock.adjust));
  api.patch('/parts/:sku/price', guard.owner, h(stock.changePrice));

  api.get('/movements', guard.owner, h(stock.movements));

  api.get('/inventory/summary', guard.staff, h(inventory.summary));

  api.get('/orders', guard.staff, h(orders.list));
  api.get('/orders/:id', guard.staff, h(orders.get));
  api.post('/orders', guard.customer, h(orders.create));
  api.post('/orders/:id/payment', guard.staff, h(orders.pay));
  api.patch('/orders/:id/status', guard.staff, h(orders.changeStatus));

  api.get('/requisition/today', guard.staff, h(requisition.today));
  api.get('/requisition/requests', guard.staff, h(requisition.listRequests));
  api.post('/requisition/requests', guard.staff, h(requisition.createRequest));
  api.patch('/requisition/requests/:id', guard.staff, h(requisition.updateRequest));

  api.get('/complaints', guard.staff, h(complaints.list));
  api.post('/complaints', guard.staff, h(complaints.create));
  api.patch('/complaints/:id', guard.staff, h(complaints.update));

  // Etapa 2: vehículos usados. (`/vehicles` es el buscador de compatibilidad de piezas, otra cosa.)
  api.get('/used-vehicles', guard.public, h(usedVehicles.list));
  api.get('/used-vehicles/:sku', guard.public, h(usedVehicles.get));
  api.post('/used-vehicles', guard.staff, h(usedVehicles.create));
  api.put('/used-vehicles/:sku', guard.staff, h(usedVehicles.update));
  api.patch('/used-vehicles/:sku/status', guard.staff, h(usedVehicles.changeStatus));
  api.delete('/used-vehicles/:sku', guard.staff, h(usedVehicles.remove));

  // Solicitudes de compra de vehículos usados: las envía un cliente con sesión; el personal las gestiona.
  api.post('/used-vehicles/:sku/requests', guard.customer, h(vehicleRequests.create));
  api.get('/vehicle-requests', guard.staff, h(vehicleRequests.list));
  api.patch('/vehicle-requests/:id', guard.staff, h(vehicleRequests.changeStatus));

  // Etapa 5: usuarios del panel (solo Dueño).
  api.get('/users', guard.owner, h(users.list));
  api.post('/users', guard.owner, h(users.create));
  api.patch('/users/:id', guard.owner, h(users.update));

  // Etapa 6: cuentas de cliente. «Mis pedidos» y el perfil son solo de la sesión de cliente; el personal ve la lista.
  api.get('/my/orders', guard.customer, account.orders);
  api.get('/my/orders/:id', guard.customer, account.order);
  api.get('/my/vehicle-requests', guard.customer, vehicleRequests.listMine);
  api.get('/my/profile', guard.customer, account.profile);
  api.patch('/my/profile', guard.customer, h(account.updateProfile));
  api.post('/my/password', guard.customer, h(account.changePassword));
  api.get('/customers', guard.staff, customerStaff.list);
  api.patch('/customers/:id', guard.owner, h(customerStaff.update));

  return api;
}
