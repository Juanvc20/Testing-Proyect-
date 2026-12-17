/**
 * Controladores: traducen HTTP ↔ servicios. Sin reglas de negocio aquí.
 * Cada fábrica recibe el servicio que necesita y devuelve sus handlers.
 */
import { ForbiddenError, UnauthorizedError } from '../domain/errors.js';
import { AUDIENCES, audienceOf } from '../domain/roles.js';
import {
  redactInventorySummary, redactRequisition, redactRequest, redactRequestList, redactComplaint, redactComplaintList,
  ownerOnlyInputErrors,
} from '../domain/redaction.js';
import { AUTH_KINDS, LOGIN_REQUIRED_MESSAGE } from '../services/authService.js';
import {
  buildSessionCookie, buildClearedSessionCookie, buildCustomerCookie, buildClearedCustomerCookie, isSecureRequest,
} from './middleware/session.js';

const SET_COOKIE_HEADER = 'Set-Cookie';

/** Quien actúa, para la auditoría: el usuario (o el correo del Dueño integrado). Lo deja el middleware de sesión. */
const actorOf = (res) => res.locals.admin.username;
const isAdmin = (res) => Boolean(res.locals.admin);
const audienceOfRequest = (res) => audienceOf(res.locals.admin);

/** Quién es el dueño de la sesión, tal como lo ve el panel (nunca incluye datos de acceso). */
const profileOf = ({ id, username, displayName, role, builtIn }) => ({ id, email: username, username, displayName, role, builtIn });

/** Campos que solo el Dueño puede indicar al crear; con el vendedor se responde 403 en vez de ignorarlos en silencio. */
function assertOwnerOnlyFields(res, input, fields) {
  if (audienceOfRequest(res) === AUDIENCES.OWNER) return;
  const offending = ownerOnlyInputErrors(input, fields);
  if (offending.length) throw new ForbiddenError(`Solo el Dueño puede indicar: ${offending.join(', ')}`);
}

/** Adónde lleva el servidor tras iniciar sesión: el panel para administración, la tienda para clientes. */
export const REDIRECTS = Object.freeze({ [AUTH_KINDS.ADMIN]: '/admin/', [AUTH_KINDS.CUSTOMER]: '/' });

const secureOption = (req) => ({ secure: isSecureRequest(req) });

/**
 * Abre la sesión del tipo indicado y borra la cookie del otro tipo (y revoca esa otra sesión si existía):
 * un navegador nunca conserva a la vez una sesión de administración y una de cliente.
 */
async function openSession(auth, req, res, { kind, token }) {
  const options = secureOption(req);
  if (kind === AUTH_KINDS.ADMIN) {
    await auth.logoutCustomer(res.locals.customerToken);
    res.append(SET_COOKIE_HEADER, buildSessionCookie(token, options));
    res.append(SET_COOKIE_HEADER, buildClearedCustomerCookie(options));
    return;
  }
  await auth.logout(res.locals.sessionToken);
  res.append(SET_COOKIE_HEADER, buildCustomerCookie(token, options));
  res.append(SET_COOKIE_HEADER, buildClearedSessionCookie(options));
}

const sessionBody = ({ kind, profile }) => ({ kind, redirect: REDIRECTS[kind], profile });

export const authController = (auth, customers) => ({
  /** Inicio de sesión único: devuelve { kind, redirect, profile } y la cookie del tipo que corresponde. */
  signIn: async (req, res) => {
    const result = await auth.signIn(req.body, req.ip);
    await openSession(auth, req, res, result);
    res.json(sessionBody({ kind: result.kind, profile: result.kind === AUTH_KINDS.ADMIN ? profileOf(result.principal) : result.customer }));
  },
  register: async (req, res) => {
    const created = await customers.register(req.body, req.ip);
    const token = auth.startCustomerSession(created);
    await openSession(auth, req, res, { kind: AUTH_KINDS.CUSTOMER, token });
    res.status(201).json(sessionBody({ kind: AUTH_KINDS.CUSTOMER, profile: customers.profile(created.id) }));
  },
  /** Cierra ambas sesiones (administración y cliente) y borra las dos cookies. */
  signOut: async (req, res) => {
    await Promise.all([auth.logout(res.locals.sessionToken), auth.logoutCustomer(res.locals.customerToken)]);
    const options = secureOption(req);
    res.append(SET_COOKIE_HEADER, buildClearedSessionCookie(options));
    res.append(SET_COOKIE_HEADER, buildClearedCustomerCookie(options));
    res.status(204).end();
  },
  session: (req, res) => {
    if (res.locals.admin) return res.json({ kind: AUTH_KINDS.ADMIN, profile: profileOf(res.locals.admin) });
    if (res.locals.customer) return res.json({ kind: AUTH_KINDS.CUSTOMER, profile: res.locals.customer });
    throw new UnauthorizedError(LOGIN_REQUIRED_MESSAGE);
  },

  // Rutas anteriores del panel (siguen funcionando igual).
  login: async (req, res) => {
    const { token, principal } = await auth.login(req.body, req.ip);
    res.set(SET_COOKIE_HEADER, buildSessionCookie(token, { secure: isSecureRequest(req) }));
    res.json(profileOf(principal));
  },
  changePassword: async (req, res) => {
    const { token } = await auth.changePassword(res.locals.admin, req.body, req.ip);
    res.set(SET_COOKIE_HEADER, buildSessionCookie(token, { secure: isSecureRequest(req) }));
    res.status(204).end();
  },
  logout: async (req, res) => {
    await auth.logout(res.locals.sessionToken);
    res.set(SET_COOKIE_HEADER, buildClearedSessionCookie({ secure: isSecureRequest(req) }));
    res.status(204).end();
  },
  me: (req, res) => res.json(profileOf(res.locals.admin)),
});

export const catalogController = (catalog) => ({
  list: (req, res) => res.json(catalog.search(req.query, { audience: audienceOfRequest(res) })),
  get: (req, res) => res.json(catalog.getPart(req.params.sku.toUpperCase(), { audience: audienceOfRequest(res) })),
  categories: (req, res) => res.json(catalog.categories()),
  vehicles: (req, res) => res.json(catalog.vehicles()),
  origins: (req, res) => res.json(catalog.origins()),
});

export const inventoryController = (inventory) => ({
  summary: (req, res) => res.json(redactInventorySummary(inventory.summary(), audienceOfRequest(res))),
  create: async (req, res) => res.status(201).json(await inventory.addPart(req.body, actorOf(res))),
  update: async (req, res) => res.json(await inventory.updatePart(req.params.sku.toUpperCase(), req.body, actorOf(res))),
  remove: async (req, res) => { await inventory.removePart(req.params.sku.toUpperCase(), actorOf(res)); res.status(204).end(); },
});

export const stockController = (stock) => ({
  adjust: async (req, res) => res.json(await stock.adjustStock(req.params.sku.toUpperCase(), req.body, actorOf(res))),
  changePrice: async (req, res) => res.json(await stock.changePrice(req.params.sku.toUpperCase(), req.body?.price)),
  movements: (req, res) => res.json(stock.listMovements(req.query)),
});

export const customerAccountController = (auth, customers, orders) => ({
  orders: (req, res) => res.json(orders.listFor(res.locals.customer.id)),
  order: (req, res) => res.json(orders.getFor(res.locals.customer.id, req.params.id.toUpperCase())),
  profile: (req, res) => res.json(customers.profile(res.locals.customer.id)),
  updateProfile: async (req, res) => res.json(await customers.updateProfile(res.locals.customer.id, req.body)),
  changePassword: async (req, res) => {
    const { token } = await auth.changeCustomerPassword(res.locals.customer.id, req.body, req.ip);
    res.set(SET_COOKIE_HEADER, buildCustomerCookie(token, secureOption(req)));
    res.status(204).end();
  },
});

export const customerStaffController = (customers) => ({
  list: (req, res) => res.json(customers.list(req.query)),
  update: async (req, res) => res.json(await customers.update(req.params.id.toUpperCase(), req.body)),
});

export const orderController = (orders) => ({
  list: (req, res) => res.json(orders.list(req.query)),
  get: (req, res) => res.json(orders.get(req.params.id.toUpperCase())),
  create: async (req, res) => res.status(201).json(await orders.placeOrder(req.body, req.ip, res.locals.customer)),
  pay: async (req, res) => res.json(await orders.registerPayment(req.params.id.toUpperCase(), req.body, actorOf(res))),
  changeStatus: async (req, res) => res.json(await orders.changeStatus(req.params.id.toUpperCase(), req.body?.status, actorOf(res))),
});

export const requisitionController = (requisition) => ({
  today: (req, res) => res.json(redactRequisition(requisition.today(), audienceOfRequest(res))),
  listRequests: (req, res) => res.json(redactRequestList(requisition.listRequests(), audienceOfRequest(res))),
  createRequest: async (req, res) => {
    assertOwnerOnlyFields(res, req.body, ['estimatedCost', 'supplier']);
    res.status(201).json(redactRequest(await requisition.addRequest(req.body), audienceOfRequest(res)));
  },
  updateRequest: async (req, res) => res.json(redactRequest(
    await requisition.updateRequestStatus(req.params.id.toUpperCase(), req.body?.status), audienceOfRequest(res),
  )),
});

export const complaintController = (complaints) => ({
  list: (req, res) => res.json(redactComplaintList(complaints.list(), audienceOfRequest(res))),
  create: async (req, res) => {
    assertOwnerOnlyFields(res, req.body, ['resolutionCost']);
    res.status(201).json(redactComplaint(await complaints.open(req.body), audienceOfRequest(res)));
  },
  update: async (req, res) => res.json(redactComplaint(
    await complaints.changeStatus(req.params.id.toUpperCase(), req.body?.status), audienceOfRequest(res),
  )),
});

export const usedVehicleController = (usedVehicles) => ({
  list: (req, res) => res.json(usedVehicles.list(req.query, { admin: isAdmin(res) })),
  get: (req, res) => res.json(usedVehicles.get(req.params.sku.toUpperCase(), { admin: isAdmin(res) })),
  create: async (req, res) => res.status(201).json(await usedVehicles.create(req.body)),
  update: async (req, res) => res.json(await usedVehicles.update(req.params.sku.toUpperCase(), req.body)),
  changeStatus: async (req, res) => res.json(await usedVehicles.changeStatus(req.params.sku.toUpperCase(), req.body?.status)),
  remove: async (req, res) => { await usedVehicles.remove(req.params.sku.toUpperCase()); res.status(204).end(); },
});

export const vehicleRequestController = (vehicleRequests) => ({
  create: async (req, res) => res.status(201).json(await vehicleRequests.create(req.params.sku.toUpperCase(), req.body, res.locals.customer)),
  listMine: (req, res) => res.json(vehicleRequests.listFor(res.locals.customer.id)),
  list: (req, res) => res.json(vehicleRequests.list(req.query)),
  changeStatus: async (req, res) => res.json(await vehicleRequests.changeStatus(req.params.id.toUpperCase(), req.body?.status, actorOf(res))),
});

export const userController = (users) => ({
  list: (req, res) => res.json(users.list()),
  create: async (req, res) => res.status(201).json(await users.create(req.body)),
  update: async (req, res) => res.json(await users.update(req.params.id.toUpperCase(), req.body, res.locals.admin)),
});
