import { requireElement } from './dom.js';
import { LIVE_STATUS } from '../live.js';

const STATUS_TEXT = Object.freeze({
  [LIVE_STATUS.ONLINE]: 'En vivo',
  [LIVE_STATUS.OFFLINE]: 'Sin conexión',
});

/**
 * Devuelve `paint(status)` para el indicador `[data-admin-live-status]`:
 * fija `data-state` y, si el elemento no tiene hijos propios, su texto visible.
 */
export function createLiveStatusIndicator(root = document) {
  const indicator = requireElement(root, '[data-admin-live-status]');
  return (status) => {
    indicator.dataset.state = status;
    if (indicator.childElementCount === 0) indicator.textContent = STATUS_TEXT[status];
  };
}
