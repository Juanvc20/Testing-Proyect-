import { ForbiddenError, UnauthorizedError } from '../../domain/errors.js';
import { ROLES, ROLE_LABELS } from '../../domain/roles.js';
import { LOGIN_REQUIRED_MESSAGE } from '../../services/authService.js';

/**
 * Política de acceso de cada ruta de /api (Etapa 5). Toda ruta debe declarar una; una prueba recorre el
 * enrutador y falla si alguna no la tiene.
 *  - public:  sin sesión.
 *  - session: cualquier sesión válida (perfil y cambio de contraseña propio).
 *  - staff:   Dueño o vendedor (operación diaria; los datos de costo se redactan para el vendedor).
 *  - owner:   solo el Dueño.
 *  - customer: solo una sesión de cliente (Etapa 6). Sin sesión, 401; con sesión de administrador, 403: la administración
 *             no compra ni usa cuentas de cliente. Las sesiones de cliente nunca pasan las políticas anteriores.
 */
export const ACCESS = Object.freeze({ PUBLIC: 'public', SESSION: 'session', STAFF: 'staff', OWNER: 'owner', CUSTOMER: 'customer' });

/** Roles que admite cada política con sesión. */
export const ROLES_BY_ACCESS = Object.freeze({
  [ACCESS.SESSION]: Object.freeze([ROLES.OWNER, ROLES.SELLER]),
  [ACCESS.STAFF]: Object.freeze([ROLES.OWNER, ROLES.SELLER]),
  [ACCESS.OWNER]: Object.freeze([ROLES.OWNER]),
});

export const CUSTOMER_ONLY_MESSAGE = 'Esta acción es solo para cuentas de cliente: las cuentas de administración no compran ni tienen «Mi cuenta»';

const forbiddenMessage = (role) => `Tu rol (${ROLE_LABELS[role] ?? role}) no tiene permiso para esta acción`;

/** Middleware reutilizable: 401 sin sesión y 403 si el rol no está en la lista. */
export function requireRole(...roles) {
  const allowed = new Set(roles);
  return (req, res, next) => {
    const { admin } = res.locals;
    if (!admin) throw new UnauthorizedError(LOGIN_REQUIRED_MESSAGE);
    if (!allowed.has(admin.role)) throw new ForbiddenError(forbiddenMessage(admin.role));
    next();
  };
}

/** Middleware: 401 sin sesión de cliente; 403 si quien llama es administración. */
export function requireCustomer(req, res, next) {
  if (res.locals.customer) return next();
  if (res.locals.admin) throw new ForbiddenError(CUSTOMER_ONLY_MESSAGE);
  throw new UnauthorizedError(LOGIN_REQUIRED_MESSAGE);
}

/** Marca un middleware con su política para que se pueda auditar desde el enrutador. */
const tagged = (policy, middleware) => Object.assign(middleware, { accessPolicy: policy });

/** Un guardia por política, listos para poner en cada ruta: `api.get('/x', guard.owner, handler)`. */
export function createAccessGuards() {
  return Object.freeze({
    public: tagged(ACCESS.PUBLIC, (req, res, next) => next()),
    session: tagged(ACCESS.SESSION, requireRole(...ROLES_BY_ACCESS[ACCESS.SESSION])),
    staff: tagged(ACCESS.STAFF, requireRole(...ROLES_BY_ACCESS[ACCESS.STAFF])),
    owner: tagged(ACCESS.OWNER, requireRole(...ROLES_BY_ACCESS[ACCESS.OWNER])),
    customer: tagged(ACCESS.CUSTOMER, requireCustomer),
  });
}

/** Lista `{ method, path, policy }` de cada ruta del enrutador (policy = `undefined` si falta). Sirve para auditar. */
export function describeRoutePolicies(router) {
  return router.stack.filter((layer) => layer.route).flatMap((layer) => {
    const policy = layer.route.stack.map((handler) => handler.handle.accessPolicy).find(Boolean);
    return Object.keys(layer.route.methods).map((method) => ({ method: method.toUpperCase(), path: layer.route.path, policy }));
  });
}
