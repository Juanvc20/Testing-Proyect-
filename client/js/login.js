import { api } from './api.js';
import { requireElement, showError, clearError, withBusyForm } from './admin/dom.js';
import { resolveRedirect } from './redirect.js';

const NETWORK_ERROR_MESSAGE = 'No se pudo conectar con el servidor. Inténtalo de nuevo.';
const MISMATCH_MESSAGE = 'Las contraseñas no coinciden';
const MODES = Object.freeze({
  login: { title: 'Iniciar sesión', text: 'Escribe tu usuario o correo y tu contraseña.', focus: 'identifier' },
  register: { title: 'Crear cuenta', text: 'Una cuenta te permite comprar y seguir tus pedidos.', focus: 'name' },
});

const messageOf = (error) => (error instanceof TypeError ? NETWORK_ERROR_MESSAGE : error.message);

/** Pantalla única de acceso: iniciar sesión y crear cuenta. El servidor dice a dónde ir según quién entra. */
function mountAuth() {
  const forms = Object.fromEntries(Object.keys(MODES).map((mode) => [mode, requireElement(document, `[data-auth-form="${mode}"]`)]));
  const title = requireElement(document, '[data-auth-title]');
  const text = requireElement(document, '[data-auth-text]');
  const modeRadios = [...document.querySelectorAll('[data-auth-modes] [name="mode"]')];

  const showMode = (mode, { focus = false } = {}) => {
    for (const [name, form] of Object.entries(forms)) form.hidden = name !== mode;
    title.textContent = MODES[mode].title;
    text.textContent = MODES[mode].text;
    if (focus) forms[mode].elements[MODES[mode].focus].focus();
  };
  for (const radio of modeRadios) radio.addEventListener('change', () => showMode(radio.value, { focus: true }));

  const bind = (mode, submit) => {
    const form = forms[mode];
    const errorBox = requireElement(form, '[data-auth-error]');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearError(errorBox);
      try {
        const session = await withBusyForm(form, () => submit(form));
        location.assign(resolveRedirect(session, location.search));
      } catch (error) {
        console.error(`No se pudo completar «${MODES[mode].title}»:`, error);
        showError(errorBox, messageOf(error));
        for (const name of ['password', 'repeat']) {
          if (form.elements[name]) form.elements[name].value = '';
        }
        form.elements.password.focus();
      }
    });
  };

  bind('login', (form) => api.login(form.elements.identifier.value.trim(), form.elements.password.value));
  bind('register', (form) => {
    const { name, email, phone, password } = form.elements;
    return api.register({ name: name.value.trim(), email: email.value.trim(), phone: phone.value.trim(), password: password.value });
  });

  // Validación nativa también para «repetir contraseña».
  const registerForm = forms.register;
  const { password, repeat } = registerForm.elements;
  const checkRepeat = () => repeat.setCustomValidity(repeat.value === password.value ? '' : MISMATCH_MESSAGE);
  password.addEventListener('input', checkRepeat);
  repeat.addEventListener('input', checkRepeat);
  registerForm.addEventListener('submit', checkRepeat, { capture: true });

  showMode('login');
}

mountAuth();
