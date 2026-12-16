/**
 * Controladores: traducen HTTP ↔ servicios. Sin reglas de negocio aquí.
 * Cada fábrica recibe el servicio que necesita y devuelve sus handlers.
 */
import { buildSessionCookie, buildClearedSessionCookie, isSecureRequest } from './middleware/session.js';

const SET_COOKIE_HEADER = 'Set-Cookie';

/** Correo del administrador autenticado (lo deja el middleware de sesión). */
const actorOf = (res) => res.locals.admin.email;
const isAdmin = (res) => Boolean(res.locals.admin);

export const authController = (auth) => ({
  login: async (req, res) => {
    const { email, token } = await auth.login(req.body, req.ip);
    res.set(SET_COOKIE_HEADER, buildSessionCookie(token, { secure: isSecureRequest(req) }));
    res.json({ email });
  },
  logout: async (req, res) => {
    await auth.logout(res.locals.sessionToken);
    res.set(SET_COOKIE_HEADER, buildClearedSessionCookie({ secure: isSecureRequest(req) }));
    res.status(204).end();
  },
  me: (req, res) => res.json({ email: actorOf(res) }),
});

export const catalogController = (catalog) => ({
  list: (req, res) => res.json(catalog.search(req.query, { admin: isAdmin(res) })),
  get: (req, res) => res.json(catalog.getPart(req.params.sku.toUpperCase(), { admin: isAdmin(res) })),
  categories: (req, res) => res.json(catalog.categories()),
  vehicles: (req, res) => res.json(catalog.vehicles()),
  origins: (req, res) => res.json(catalog.origins()),
});

export const inventoryController = (inventory) => ({
  summary: (req, res) => res.json(inventory.summary()),
  create: async (req, res) => res.status(201).json(await inventory.addPart(req.body, actorOf(res))),
  update: async (req, res) => res.json(await inventory.updatePart(req.params.sku.toUpperCase(), req.body, actorOf(res))),
  remove: async (req, res) => { await inventory.removePart(req.params.sku.toUpperCase(), actorOf(res)); res.status(204).end(); },
});

export const stockController = (stock) => ({
  adjust: async (req, res) => res.json(await stock.adjustStock(req.params.sku.toUpperCase(), req.body, actorOf(res))),
  changePrice: async (req, res) => res.json(await stock.changePrice(req.params.sku.toUpperCase(), req.body?.price)),
  movements: (req, res) => res.json(stock.listMovements(req.query)),
});

export const orderController = (orders) => ({
  list: (req, res) => res.json(orders.list(req.query)),
  get: (req, res) => res.json(orders.get(req.params.id.toUpperCase())),
  create: async (req, res) => res.status(201).json(await orders.placeOrder(req.body, req.ip)),
  pay: async (req, res) => res.json(await orders.registerPayment(req.params.id.toUpperCase(), req.body, actorOf(res))),
  changeStatus: async (req, res) => res.json(await orders.changeStatus(req.params.id.toUpperCase(), req.body?.status, actorOf(res))),
});

export const requisitionController = (requisition) => ({
  today: (req, res) => res.json(requisition.today()),
  listRequests: (req, res) => res.json(requisition.listRequests()),
  createRequest: async (req, res) => res.status(201).json(await requisition.addRequest(req.body)),
  updateRequest: async (req, res) => res.json(await requisition.updateRequestStatus(req.params.id.toUpperCase(), req.body?.status)),
});

export const complaintController = (complaints) => ({
  list: (req, res) => res.json(complaints.list()),
  create: async (req, res) => res.status(201).json(await complaints.open(req.body)),
  update: async (req, res) => res.json(await complaints.changeStatus(req.params.id.toUpperCase(), req.body?.status)),
});

export const usedVehicleController = (usedVehicles) => ({
  list: (req, res) => res.json(usedVehicles.list(req.query, { admin: isAdmin(res) })),
  get: (req, res) => res.json(usedVehicles.get(req.params.sku.toUpperCase(), { admin: isAdmin(res) })),
  create: async (req, res) => res.status(201).json(await usedVehicles.create(req.body)),
  update: async (req, res) => res.json(await usedVehicles.update(req.params.sku.toUpperCase(), req.body)),
  changeStatus: async (req, res) => res.json(await usedVehicles.changeStatus(req.params.sku.toUpperCase(), req.body?.status)),
  remove: async (req, res) => { await usedVehicles.remove(req.params.sku.toUpperCase()); res.status(204).end(); },
});
