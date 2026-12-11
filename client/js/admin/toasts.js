import { requireElement } from './dom.js';

const TOAST_DURATION_MS = 4000;
const ERROR_TOAST_DURATION_MS = 7000;

/**
 * Avisos en la región `[data-admin-toasts]`, clonando la plantilla `[data-admin-toast]`.
 * Devuelve `toast(message, { error })`.
 */
export function createToaster(root = document) {
  const region = requireElement(root, '[data-admin-toasts]');
  const template = requireElement(root, 'template[data-admin-toast]');

  return function toast(message, { error = false } = {}) {
    const element = template.content.firstElementChild.cloneNode(true);
    const messageSelector = '[data-field="message"]';
    const messageElement = element.matches(messageSelector) ? element : requireElement(element, messageSelector);
    messageElement.textContent = message;
    if (error) element.dataset.state = 'error';
    region.append(element);
    setTimeout(() => element.remove(), error ? ERROR_TOAST_DURATION_MS : TOAST_DURATION_MS);
  };
}
