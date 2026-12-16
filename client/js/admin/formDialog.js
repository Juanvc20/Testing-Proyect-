import { requireElement, showError, clearError, withBusyForm } from './dom.js';

/**
 * Diálogo con formulario: abre, envía y muestra el error en el propio diálogo.
 * `submit(values)` recibe los campos del formulario; si termina sin lanzar, el diálogo se cierra.
 * Devuelve `{ open(prepare?), close, form, dialog }`; `prepare(form)` rellena el formulario al abrir.
 */
export function createFormDialog(root, { dialogSelector, formSelector, focusField, submit }) {
  const dialog = requireElement(root, dialogSelector);
  const form = requireElement(dialog, formSelector);
  const errorBox = requireElement(dialog, '[data-admin-form-error]');
  const closeButton = requireElement(dialog, '[data-action="dialog-close"]');

  closeButton.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(errorBox);
    try {
      await withBusyForm(form, () => submit(Object.fromEntries(new FormData(form))));
      dialog.close();
    } catch (error) {
      console.error(`No se pudo enviar el formulario ${formSelector}:`, error);
      showError(errorBox, error.message);
    }
  });

  return {
    dialog,
    form,
    open(prepare) {
      form.reset();
      clearError(errorBox);
      prepare?.(form);
      dialog.showModal();
      if (focusField) form.elements[focusField]?.focus();
    },
    close: () => dialog.close(),
  };
}
