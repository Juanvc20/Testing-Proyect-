import { api } from './api.js';

const HTTP_UNAUTHORIZED = 401;
const listeners = new Set();
let current = null;
let pending = null;

/** Sesión actual `{ kind: 'admin' | 'customer', profile }` o `null` sin sesión. */
export const getSession = () => current;

export const isCustomerSession = (session = current) => session?.kind === 'customer';

function setSession(next) {
  current = next;
  for (const listener of [...listeners]) listener(current);
}

/**
 * Consulta al servidor quién tiene la sesión (una sola petición a la vez). Sin sesión (401) devuelve `null`;
 * si el servidor no responde, conserva lo último que sabía y lo registra.
 */
export function refreshSession() {
  pending ??= (async () => {
    try {
      const session = await api.session();
      setSession(session);
    } catch (error) {
      if (error?.status === HTTP_UNAUTHORIZED) setSession(null);
      else console.error('No se pudo consultar la sesión:', error);
    } finally {
      pending = null;
    }
    return current;
  })();
  return pending;
}

let loaded = null;
/** Como `refreshSession`, pero solo la primera vez: después devuelve la sesión ya conocida. */
export function loadSession() {
  loaded ??= refreshSession();
  return loaded;
}

/** Cierra la sesión en el servidor (ambas cookies) y olvida la local. */
export async function signOut() {
  await api.logout();
  setSession(null);
}

export function onSessionChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
