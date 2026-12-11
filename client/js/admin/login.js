import { adminApi } from './adminApi.js';
import { requireElement, showError, clearError, withBusyForm } from './dom.js';

const PANEL_PAGE = '/admin/';
const NETWORK_ERROR_MESSAGE = 'No se pudo conectar con el servidor. Inténtalo de nuevo.';

/** Pantalla de acceso: envía las credenciales y entra al panel. */
function mountLogin() {
  const form = requireElement(document, '[data-admin-login-form]');
  const errorBox = requireElement(form, '[data-admin-login-error]');
  const email = requireElement(form, '[name="email"]');
  const password = requireElement(form, '[name="password"]');
  requireElement(form, '[data-admin-login-submit]');

  const signIn = async () => {
    await adminApi.login(email.value.trim(), password.value);
    location.assign(PANEL_PAGE);
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(errorBox);
    try {
      await withBusyForm(form, signIn);
    } catch (error) {
      console.error('No se pudo iniciar sesión:', error);
      showError(errorBox, error instanceof TypeError ? NETWORK_ERROR_MESSAGE : error.message);
      password.value = '';
      password.focus();
    }
  });
}

mountLogin();
