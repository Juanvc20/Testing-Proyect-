import { ApiError } from '../api.js';

/** Cliente de la API para el panel. La sesión viaja en la cookie HttpOnly del navegador. */
export const LOGIN_PAGE = '/login.html';
const HTTP_UNAUTHORIZED = 401;
const HTTP_NO_CONTENT = 204;

const query = (params = {}) => {
  const search = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  return search.toString() ? `?${search}` : '';
};

/**
 * @param {string} path
 * @param {{ method?: string, body?: unknown, redirectOnUnauthorized?: boolean }} [options]
 * Si la sesión caduca (401), lleva al login, salvo en las llamadas que lo desactivan.
 */
async function request(path, { method = 'GET', body, redirectOnUnauthorized = true } = {}) {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === HTTP_NO_CONTENT) return null;

  const data = await readJson(response, path);
  if (response.ok) return data;

  if (response.status === HTTP_UNAUTHORIZED && redirectOnUnauthorized) location.assign(LOGIN_PAGE);
  const detail = Array.isArray(data.details) ? `: ${data.details.join('; ')}` : '';
  throw new ApiError(`${data.error ?? `Error ${response.status}`}${detail}`, response.status, data.details);
}

/** Lee el cuerpo JSON; si no lo es (p. ej. un error de un proxy), lo registra y devuelve `{}` para dar el mensaje por estado HTTP. */
async function readJson(response, path) {
  try {
    return await response.json();
  } catch (error) {
    console.error(`La respuesta de ${path} (HTTP ${response.status}) no es JSON:`, error);
    return {};
  }
}

export const adminApi = {
  // Etapa 6: el cierre de sesión es el común a todos (borra las dos cookies). El inicio de sesión vive en /login.html.
  logout: () => request('/auth/logout', { method: 'POST', redirectOnUnauthorized: false }),
  me: () => request('/admin/me'),

  categories: () => request('/categories'),
  parts: () => request('/parts?sort=sku'),
  createPart: (part) => request('/parts', { method: 'POST', body: part }),
  updatePart: (sku, part) => request(`/parts/${encodeURIComponent(sku)}`, { method: 'PUT', body: part }),
  deletePart: (sku) => request(`/parts/${encodeURIComponent(sku)}`, { method: 'DELETE' }),
  adjustStock: (sku, change) => request(`/parts/${encodeURIComponent(sku)}/stock`, { method: 'POST', body: change }),
  changePrice: (sku, price) => request(`/parts/${encodeURIComponent(sku)}/price`, { method: 'PATCH', body: { price } }),
  usedVehicles: () => request('/used-vehicles'),
  createUsedVehicle: (vehicle) => request('/used-vehicles', { method: 'POST', body: vehicle }),
  updateUsedVehicle: (sku, vehicle) => request(`/used-vehicles/${encodeURIComponent(sku)}`, { method: 'PUT', body: vehicle }),
  changeUsedVehicleStatus: (sku, status) => request(`/used-vehicles/${encodeURIComponent(sku)}/status`, { method: 'PATCH', body: { status } }),
  deleteUsedVehicle: (sku) => request(`/used-vehicles/${encodeURIComponent(sku)}`, { method: 'DELETE' }),
  orders: () => request('/orders'),
  registerOrderPayment: (id, payment) => request(`/orders/${encodeURIComponent(id)}/payment`, { method: 'POST', body: payment }),
  changeOrderStatus: (id, status) => request(`/orders/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: { status } }),
  movements: (filters) => request(`/movements${query(filters)}`),

  complaints: () => request('/complaints'),
  createComplaint: (complaint) => request('/complaints', { method: 'POST', body: complaint }),
  changeComplaintStatus: (id, status) => request(`/complaints/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status } }),

  requisition: () => request('/requisition/today'),
  requisitionRequests: () => request('/requisition/requests'),
  createRequisitionRequest: (input) => request('/requisition/requests', { method: 'POST', body: input }),
  changeRequestStatus: (id, status) => request(`/requisition/requests/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status } }),

  vehicleRequests: () => request('/vehicle-requests'),
  changeVehicleRequestStatus: (id, status) => request(`/vehicle-requests/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status } }),

  customers: () => request('/customers'),
  updateCustomer: (id, changes) => request(`/customers/${encodeURIComponent(id)}`, { method: 'PATCH', body: changes }),

  users: () => request('/users'),
  createUser: (user) => request('/users', { method: 'POST', body: user }),
  updateUser: (id, changes) => request(`/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: changes }),
  changePassword: (currentPassword, newPassword) => request('/admin/password', { method: 'POST', body: { currentPassword, newPassword } }),
};
