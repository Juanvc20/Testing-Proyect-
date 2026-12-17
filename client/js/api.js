/** Cliente de la API REST. Un solo lugar para URLs, JSON y errores. */

export class ApiError extends Error {
  constructor(message, status, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

async function request(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = Array.isArray(data.details) ? `: ${data.details.join('; ')}` : '';
    throw new ApiError((data.error || `Error ${res.status}`) + detail, res.status, data.details);
  }
  return data;
}

const query = (params = {}) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  return q.toString() ? `?${q}` : '';
};

export const api = {
  categories: () => request('/categories'),
  vehicles: () => request('/vehicles'),
  origins: () => request('/origins'),

  parts: (filters) => request(`/parts${query(filters)}`),
  part: (sku) => request(`/parts/${encodeURIComponent(sku)}`),
  createPart: (part) => request('/parts', { method: 'POST', body: part }),
  updatePart: (sku, part) => request(`/parts/${encodeURIComponent(sku)}`, { method: 'PUT', body: part }),
  deletePart: (sku) => request(`/parts/${encodeURIComponent(sku)}`, { method: 'DELETE' }),

  // Etapa 2: vehículos usados de segunda mano (distinto de `vehicles`, el buscador de compatibilidad de piezas).
  usedVehicles: (filters) => request(`/used-vehicles${query(filters)}`),
  usedVehicle: (sku) => request(`/used-vehicles/${encodeURIComponent(sku)}`),
  /** «Quiero comprarlo»: solicitud de compra de un vehículo (requiere cuenta de cliente). `message` es opcional. */
  requestVehicle: (sku, message) => request(`/used-vehicles/${encodeURIComponent(sku)}/requests`, { method: 'POST', body: message ? { message } : {} }),

  inventorySummary: () => request('/inventory/summary'),

  orders: () => request('/orders'),
  placeOrder: (order) => request('/orders', { method: 'POST', body: order }),

  requisition: () => request('/requisition/today'),
  createRequest: (r) => request('/requisition/requests', { method: 'POST', body: r }),
  setRequestStatus: (id, status) => request(`/requisition/requests/${id}`, { method: 'PATCH', body: { status } }),

  // Etapa 6: cuentas de cliente y un solo inicio de sesión para todos.
  login: (identifier, password) => request('/auth/login', { method: 'POST', body: { identifier, password } }),
  register: (account) => request('/auth/register', { method: 'POST', body: account }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  session: () => request('/auth/me'),
  myProfile: () => request('/my/profile'),
  updateProfile: (changes) => request('/my/profile', { method: 'PATCH', body: changes }),
  changePassword: (currentPassword, newPassword) => request('/my/password', { method: 'POST', body: { currentPassword, newPassword } }),
  myOrders: () => request('/my/orders'),
  myOrder: (id) => request(`/my/orders/${encodeURIComponent(id)}`),
  myVehicleRequests: () => request('/my/vehicle-requests'),

  complaints: () => request('/complaints'),
  createComplaint: (c) => request('/complaints', { method: 'POST', body: c }),
  setComplaintStatus: (id, status) => request(`/complaints/${id}`, { method: 'PATCH', body: { status } }),
};
