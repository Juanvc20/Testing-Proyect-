import { adminApi } from './adminApi.js';
import { requireElement } from './dom.js';
import { createFormDialog } from './formDialog.js';

const MISMATCH_MESSAGE = 'Las contraseñas nuevas no coinciden';

/** «Cambiar contraseña» del usuario guardado. El servidor renueva la cookie, así que la sesión sigue abierta. */
export function mountPasswordDialog(root, { toast }) {
  const button = requireElement(root, '[data-action="password-change"]');
  const dialog = createFormDialog(root, {
    dialogSelector: '[data-admin-password-dialog]',
    formSelector: '[data-admin-password-form]',
    focusField: 'currentPassword',
    submit: async (values) => {
      if (values.newPassword !== values.confirmPassword) throw new Error(MISMATCH_MESSAGE);
      await adminApi.changePassword(values.currentPassword, values.newPassword);
      toast('Contraseña cambiada. Las demás sesiones de tu cuenta se cerraron');
    },
  });
  button.addEventListener('click', () => dialog.open());
  return { button };
}
