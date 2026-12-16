/**
 * Adónde lleva el inicio de sesión. El servidor decide el destino según quién entró (`redirect`); el cliente solo
 * puede pedir, con `?next=`, una vista de la tienda de una lista cerrada. Cualquier otro valor se ignora: no hay
 * redirecciones abiertas (ni a otros sitios, ni al panel, ni a rutas con barras o esquemas).
 */
export const SHOP_NEXT_ROUTES = Object.freeze(['carrito', 'cuenta', 'catalogo', 'usados', 'tienda']);
const SERVER_REDIRECTS = Object.freeze(['/', '/admin/']);
const CUSTOMER_KIND = 'customer';
const SHOP_HOME = '/';

/** Vista de la tienda pedida en `?next=` si está en la lista blanca; si no, `null`. */
export function safeNextRoute(search) {
  const next = new URLSearchParams(search).get('next');
  return typeof next === 'string' && SHOP_NEXT_ROUTES.includes(next) ? next : null;
}

/** Ruta a la que navegar tras entrar: `{ kind, redirect }` es la respuesta del servidor. `?next=` solo cuenta para clientes. */
export function resolveRedirect({ kind, redirect }, search = '') {
  const target = SERVER_REDIRECTS.includes(redirect) ? redirect : SHOP_HOME;
  const next = kind === CUSTOMER_KIND ? safeNextRoute(search) : null;
  return next ? `${SHOP_HOME}#${next}` : target;
}
