import { ValidationError, ConflictError } from './errors.js';

export const COMPLAINT_STATUS = Object.freeze({
  OPEN: 'Abierta',
  IN_PROGRESS: 'En proceso',
  RESOLVED: 'Resuelta',
});

/** Transiciones permitidas. Una queja resuelta puede reabrirse si el cliente vuelve. */
const TRANSITIONS = Object.freeze({
  [COMPLAINT_STATUS.OPEN]: [COMPLAINT_STATUS.IN_PROGRESS, COMPLAINT_STATUS.RESOLVED],
  [COMPLAINT_STATUS.IN_PROGRESS]: [COMPLAINT_STATUS.RESOLVED, COMPLAINT_STATUS.OPEN],
  [COMPLAINT_STATUS.RESOLVED]: [COMPLAINT_STATUS.OPEN],
});

export function createComplaint(input) {
  const complaint = {
    orderId: String(input.orderId ?? '').trim().toUpperCase(),
    detail: String(input.detail ?? '').trim(),
    action: String(input.action ?? '').trim(),
    resolutionCost: Number(input.resolutionCost ?? 0),
    status: COMPLAINT_STATUS.OPEN,
  };
  const errors = [];
  if (!complaint.orderId) errors.push('orderId es obligatorio');
  if (!complaint.detail) errors.push('detail es obligatorio');
  if (!(complaint.resolutionCost >= 0)) errors.push('resolutionCost debe ser ≥ 0');
  if (errors.length) throw new ValidationError('La queja tiene datos inválidos', errors);
  return complaint;
}

export function canTransition(from, to) {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

export function transition(complaint, to) {
  if (!Object.values(COMPLAINT_STATUS).includes(to)) {
    throw new ValidationError(`Estado desconocido: ${to}`);
  }
  if (!canTransition(complaint.status, to)) {
    throw new ConflictError(`No se puede pasar de "${complaint.status}" a "${to}"`);
  }
  return { ...complaint, status: to };
}

export const isOpen = (c) => c.status !== COMPLAINT_STATUS.RESOLVED;
