/** Roles del panel y visibilidad por rol. La autorización real es del servidor: esto es solo comodidad. */
export const ROLES = Object.freeze({ OWNER: 'dueno', SELLER: 'vendedor' });

export const ROLE_LABELS = Object.freeze({ [ROLES.OWNER]: 'Dueño', [ROLES.SELLER]: 'Vendedor' });

export const roleLabel = (role) => ROLE_LABELS[role] ?? role;

/** ¿Este rol aparece en el atributo `data-admin-role` (roles separados por espacios)? */
export function roleAllowed(attribute, role) {
  return String(attribute ?? '').split(/\s+/).filter(Boolean).includes(role);
}

/**
 * Muestra u oculta (atributo `hidden`) todo lo marcado con `data-admin-role` bajo `root`
 * (y el propio `root`). Sin el rol en la lista, el elemento queda oculto.
 */
export function applyRoleVisibility(root, role) {
  const marked = [...root.querySelectorAll('[data-admin-role]')];
  if (root.matches?.('[data-admin-role]')) marked.push(root);
  for (const element of marked) element.hidden = !roleAllowed(element.dataset.adminRole, role);
}
