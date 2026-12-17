import express from 'express';
import { createRepositories } from './repositories/index.js';
import { CatalogService } from './services/catalogService.js';
import { InventoryService } from './services/inventoryService.js';
import { OrderService } from './services/orderService.js';
import { RequisitionService } from './services/requisitionService.js';
import { ComplaintService } from './services/complaintService.js';
import { StockService } from './services/stockService.js';
import { StockLedger } from './services/stockLedger.js';
import { UsedVehicleService } from './services/usedVehicleService.js';
import { VehicleRequestService } from './services/vehicleRequestService.js';
import { UserService } from './services/userService.js';
import { CustomerService } from './services/customerService.js';
import { AuthService } from './services/authService.js';
import { OrderRateLimiter } from './services/orderRateLimiter.js';
import { EventBus } from './services/eventBus.js';
import { createApiRouter } from './http/routes.js';
import { createSessionMiddleware } from './http/middleware/session.js';
import { securityHeaders } from './http/middleware/securityHeaders.js';
import { requireSameOrigin } from './http/middleware/sameOrigin.js';
import { createAdminPageGuard } from './http/middleware/adminPages.js';
import { notFound, errorHandler } from './http/middleware/errors.js';

/**
 * Raíz de composición: el único lugar donde se conectan las piezas.
 * `admin` trae { adminEmail, passwordHash, sessionSecret } (ver config.js).
 */
export function createServices(store, { clock, admin, limits = {} } = {}) {
  const repos = createRepositories(store);
  const events = new EventBus();
  const ledger = new StockLedger({ ...repos, events, clock });
  return {
    events,
    auth: new AuthService({ ...admin, users: repos.users, customers: repos.customers, clock }),
    users: new UserService({ users: repos.users, ownerEmail: admin?.adminEmail, clock }),
    customers: new CustomerService({ customers: repos.customers, users: repos.users, ownerEmail: admin?.adminEmail, clock, maxRegistrations: limits.registrations }),
    catalog: new CatalogService(repos),
    inventory: new InventoryService({ ...repos, ledger, events, clock }),
    stock: new StockService({ ...repos, ledger, events, clock }),
    orders: new OrderService({
      ...repos, ledger, events, clock, limiter: limits.orders ? new OrderRateLimiter({ maxOrders: limits.orders, clock }) : undefined,
    }),
    requisition: new RequisitionService({ ...repos, clock }),
    complaints: new ComplaintService({ ...repos, clock }),
    usedVehicles: new UsedVehicleService({ ...repos, events, clock }),
    vehicleRequests: new VehicleRequestService({ ...repos, events, clock, maxRequests: limits.vehicleRequests }),
  };
}

export function createApp({ store, clientDir, clock, admin, heartbeatMs, trustProxy = false, limits }) {
  const app = express();
  // Detrás de un proxy (Render, etc.) `req.ip` y `req.secure` salen de X-Forwarded-*. Sin esto, todos
  // los clientes compartirían la IP del proxy y el límite de intentos de login bloquearía a todos a la vez.
  app.set('trust proxy', trustProxy);
  const services = createServices(store, { clock, admin, limits });
  const session = createSessionMiddleware(services.auth);

  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(session.attachSessions);
  app.use('/api', requireSameOrigin);
  app.use(express.json({ limit: '100kb' }));

  app.use('/api', createApiRouter(services, { heartbeatMs }));
  app.use('/api', notFound);

  if (clientDir) {
    // Ninguna página declara icono: el navegador pide /favicon.ico por su cuenta y recibía un 404 en la consola.
    app.get('/favicon.ico', (req, res) => res.status(204).end());
    app.use(createAdminPageGuard());
    app.use(express.static(clientDir, { extensions: ['html'] }));
  }

  app.use(errorHandler);
  return app;
}
