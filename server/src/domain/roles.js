/** Roles del panel (Etapa 5). `dueno` lo hace todo; `vendedor` opera sin ver datos de costo. */
export const ROLES = Object.freeze({ OWNER: 'dueno', SELLER: 'vendedor' });

export const ROLE_LIST = Object.freeze(Object.values(ROLES));

export const ROLE_LABELS = Object.freeze({ [ROLES.OWNER]: 'Dueño', [ROLES.SELLER]: 'Vendedor' });

/** Quién consulta: determina qué campos de una respuesta puede ver. */
export const AUDIENCES = Object.freeze({ PUBLIC: 'public', SELLER: 'seller', OWNER: 'owner' });

/**
 * Audiencia de una sesión. Sin sesión es público; solo el Dueño ve todo y cualquier otro rol
 * (incluido uno desconocido) recibe la vista con los campos internos redactados.
 */
export function audienceOf(admin) {
  if (!admin) return AUDIENCES.PUBLIC;
  return admin.role === ROLES.OWNER ? AUDIENCES.OWNER : AUDIENCES.SELLER;
}
