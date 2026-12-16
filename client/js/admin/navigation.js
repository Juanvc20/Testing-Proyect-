import { roleAllowed, roleLabel } from './roles.js';

const DEFAULT_VIEW = 'inventario';
/** Ancho (64rem) hasta el que el panel lateral se despliega como superposición en vez de fijo. */
const OVERLAY_MEDIA_QUERY = '(max-width: 64rem)';

/** Marca con `aria-current="page"` el enlace de la vista activa, al cargar y al cambiar el hash. */
export function mountNavigation(root = document, { role = null } = {}) {
  const links = [...root.querySelectorAll('[data-admin-nav]')];
  const knownViews = new Set(links.map((link) => link.dataset.adminNav));
  const forbiddenViews = role ? restrictedViews(root, role) : new Set();
  const notice = role ? root.querySelector('[data-admin-forbidden]') : null;

  const paint = () => {
    const requested = location.hash.replace(/^#/, '');
    const isForbidden = forbiddenViews.has(requested);
    // Una vista no permitida al rol no se muestra rota: se explica con un aviso claro y no se marca ningún enlace.
    if (notice) {
      notice.hidden = !isForbidden;
      const roleName = notice.querySelector('[data-admin-forbidden-role]');
      if (roleName) roleName.textContent = roleLabel(role);
    }
    const active = activeView({ requested, isForbidden, knownViews });
    for (const link of links) {
      if (link.dataset.adminNav === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  };

  window.addEventListener('hashchange', paint);
  paint();
  mountMenuToggle(root, links);
}

/** Vista que se marca en el menú: ninguna si es una vista prohibida; la de inicio si el hash no es de ninguna. */
function activeView({ requested, isForbidden, knownViews }) {
  if (isForbidden) return null;
  return knownViews.has(requested) ? requested : DEFAULT_VIEW;
}

/** Nombres de las vistas (`data-admin-view`) que el rol no puede abrir. */
function restrictedViews(root, role) {
  const views = [...root.querySelectorAll('[data-admin-view][data-admin-role]')];
  return new Set(views.filter((view) => !roleAllowed(view.dataset.adminRole, role)).map((view) => view.dataset.adminView));
}

/**
 * Menú móvil: la casilla opcional `[data-admin-menu-toggle]` se desmarca al elegir un enlace
 * del panel y con la tecla Esc. Si el HTML no la trae, no hace nada.
 */
function mountMenuToggle(root, links) {
  const toggle = root.querySelector('[data-admin-menu-toggle]');
  if (!toggle) return;

  // Cierre automático solo con el panel desplegado como superposición (mismo corte que el CSS, 64rem).
  // En escritorio ancho la casilla marcada significa "colapsado a mano" y no se toca.
  const close = () => {
    if (window.matchMedia(OVERLAY_MEDIA_QUERY).matches) toggle.checked = false;
  };
  for (const link of links) link.addEventListener('click', close);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && toggle.checked) close();
  });
}
