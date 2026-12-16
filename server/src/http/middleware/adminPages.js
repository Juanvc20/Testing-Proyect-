import path from 'node:path';

const ADMIN_PREFIX = '/admin';
/** Etapa 6: una sola pantalla de acceso para todos. La antigua del panel solo redirige a ella. */
export const LOGIN_PAGE = '/login.html';
const LEGACY_ADMIN_LOGIN_PATHS = new Set(['/admin/login.html', '/admin/login']);
const PAGE_METHODS = new Set(['GET', 'HEAD']);

/**
 * Guardia de las páginas del panel: todo bajo /admin exige sesión de administrador y, sin ella, lleva a la pantalla
 * única de acceso (/login.html). Una sesión de cliente no cuenta. `/admin/login.html` ya no es una pantalla propia: redirige.
 * Se decide sobre la ruta normalizada para que variantes (mayúsculas, `%69ndex.html`,
 * `/admin//index`, `\`, `..`) no esquiven la guardia.
 * Los recursos /css/admin/** y /js/admin/** no cuelgan de /admin y siguen siendo públicos.
 */
export function createAdminPageGuard() {
  return (req, res, next) => {
    if (!PAGE_METHODS.has(req.method)) return next();
    const pathname = normalizedPathname(req.path);
    if (LEGACY_ADMIN_LOGIN_PATHS.has(pathname)) return res.redirect(302, LOGIN_PAGE);
    if (!isProtectedAdminPath(pathname) || res.locals.admin) return next();
    return res.redirect(302, LOGIN_PAGE);
  };
}

function isProtectedAdminPath(pathname) {
  return pathname === ADMIN_PREFIX || pathname.startsWith(`${ADMIN_PREFIX}/`);
}

function normalizedPathname(rawPath) {
  const decoded = safeDecode(rawPath).replaceAll('\\', '/').toLowerCase();
  const normalized = path.posix.normalize(decoded);
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') || '/' : normalized;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
