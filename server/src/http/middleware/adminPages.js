import path from 'node:path';

const ADMIN_PREFIX = '/admin';
const LOGIN_PAGE = '/admin/login.html';
const PUBLIC_ADMIN_PATHS = new Set([LOGIN_PAGE, '/admin/login']);
const PAGE_METHODS = new Set(['GET', 'HEAD']);

/**
 * Guardia de las páginas del panel: todo bajo /admin exige sesión salvo la página de login.
 * Se decide sobre la ruta normalizada para que variantes (mayúsculas, `%69ndex.html`,
 * `/admin//index`, `\`, `..`) no esquiven la guardia.
 * Los recursos /css/admin/** y /js/admin/** no cuelgan de /admin y siguen siendo públicos.
 */
export function createAdminPageGuard() {
  return (req, res, next) => {
    if (!PAGE_METHODS.has(req.method)) return next();
    const pathname = normalizedPathname(req.path);
    if (!isProtectedAdminPath(pathname) || res.locals.admin) return next();
    return res.redirect(302, LOGIN_PAGE);
  };
}

function isProtectedAdminPath(pathname) {
  const isAdminArea = pathname === ADMIN_PREFIX || pathname.startsWith(`${ADMIN_PREFIX}/`);
  return isAdminArea && !PUBLIC_ADMIN_PATHS.has(pathname);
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
