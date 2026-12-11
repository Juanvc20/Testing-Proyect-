const DEFAULT_VIEW = 'inventario';
/** Ancho (64rem) hasta el que el panel lateral se despliega como superposición en vez de fijo. */
const OVERLAY_MEDIA_QUERY = '(max-width: 64rem)';

/** Marca con `aria-current="page"` el enlace de la vista activa, al cargar y al cambiar el hash. */
export function mountNavigation(root = document) {
  const links = [...root.querySelectorAll('[data-admin-nav]')];
  const knownViews = new Set(links.map((link) => link.dataset.adminNav));

  const paint = () => {
    const requested = location.hash.replace(/^#/, '');
    const active = knownViews.has(requested) ? requested : DEFAULT_VIEW;
    for (const link of links) {
      if (link.dataset.adminNav === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  };

  window.addEventListener('hashchange', paint);
  paint();
  mountMenuToggle(root, links);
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
