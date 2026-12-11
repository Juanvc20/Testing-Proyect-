import { requireElement } from './dom.js';

/**
 * Diálogo de confirmación `<dialog data-admin-confirm-dialog>`.
 * Devuelve `confirmAction(message) → Promise<boolean>`; cerrar con Esc cuenta como "no".
 */
export function createConfirmDialog(root = document) {
  const dialog = requireElement(root, '[data-admin-confirm-dialog]');
  const messageElement = requireElement(dialog, '[data-admin-confirm-message]');
  const yesButton = requireElement(dialog, '[data-action="confirm-yes"]');
  const noButton = requireElement(dialog, '[data-action="confirm-no"]');

  return function confirmAction(message) {
    if (typeof message !== 'string' || !message) throw new Error('La confirmación necesita un mensaje');
    messageElement.textContent = message;

    return new Promise((resolve) => {
      // Se responde y se limpia al instante: el evento `close` del <dialog> puede llegar tarde.
      const finish = (answer) => {
        yesButton.removeEventListener('click', onYes);
        noButton.removeEventListener('click', onNo);
        dialog.removeEventListener('close', onClose);
        if (dialog.open) dialog.close();
        resolve(answer);
      };
      const onYes = () => finish(true);
      const onNo = () => finish(false);
      const onClose = () => finish(false); // Esc u otro cierre sin responder
      yesButton.addEventListener('click', onYes);
      noButton.addEventListener('click', onNo);
      dialog.addEventListener('close', onClose);
      dialog.showModal();
    });
  };
}
