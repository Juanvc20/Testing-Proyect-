import { AUDIENCES } from './roles.js';

/**
 * Redacción de datos internos por audiencia (Etapa 5). El vendedor opera la tienda pero no ve lo que el
 * negocio paga: costo, margen, proveedor, valor del stock a costo, costo de las soluciones de quejas.
 * Todas son funciones puras: devuelven copias y nunca modifican lo recibido. Con la audiencia del
 * Dueño devuelven el dato tal cual; el público no llega aquí (esas rutas exigen sesión).
 */

const omit = (object, fields) => Object.fromEntries(Object.entries(object).filter(([key]) => !fields.includes(key)));
const isOwner = (audience) => audience === AUDIENCES.OWNER;

export const SELLER_HIDDEN_PART_FIELDS = Object.freeze(['cost', 'margin', 'supplier']);
export const SELLER_HIDDEN_SUMMARY_FIELDS = Object.freeze(['valueAtCost', 'transitValueAtCost']);
export const SELLER_HIDDEN_REQUISITION_LINE_FIELDS = Object.freeze(['unitCost', 'supplier']);
export const SELLER_HIDDEN_REQUISITION_TOTAL_FIELDS = Object.freeze(['purchaseTotal']);
export const SELLER_HIDDEN_REQUEST_FIELDS = Object.freeze(['estimatedCost', 'supplier']);
export const SELLER_HIDDEN_COMPLAINT_FIELDS = Object.freeze(['resolutionCost']);

/** Pieza (vista de administrador) sin costo, margen ni proveedor. */
export function redactPart(part, audience) {
  return isOwner(audience) ? part : omit(part, SELLER_HIDDEN_PART_FIELDS);
}

export function redactPartList(result, audience) {
  return isOwner(audience) ? result : { ...result, items: result.items.map((part) => redactPart(part, audience)) };
}

/** Resumen de inventario sin el valor del stock (ni del tránsito) a costo. */
export function redactInventorySummary(summary, audience) {
  return isOwner(audience) ? summary : omit(summary, SELLER_HIDDEN_SUMMARY_FIELDS);
}

/** Requisa del día sin costo unitario, proveedor ni total de compra. */
export function redactRequisition(requisition, audience) {
  if (isOwner(audience)) return requisition;
  return {
    ...requisition,
    lines: requisition.lines.map((line) => omit(line, SELLER_HIDDEN_REQUISITION_LINE_FIELDS)),
    totals: omit(requisition.totals, SELLER_HIDDEN_REQUISITION_TOTAL_FIELDS),
  };
}

/** Solicitud de cliente sin costo estimado ni proveedor. */
export function redactRequest(request, audience) {
  return isOwner(audience) ? request : omit(request, SELLER_HIDDEN_REQUEST_FIELDS);
}

export function redactRequestList(requests, audience) {
  return isOwner(audience) ? requests : requests.map((request) => redactRequest(request, audience));
}

/** Queja sin el costo de la solución (es un gasto del negocio). */
export function redactComplaint(complaint, audience) {
  return isOwner(audience) ? complaint : omit(complaint, SELLER_HIDDEN_COMPLAINT_FIELDS);
}

export function redactComplaintList(result, audience) {
  if (isOwner(audience)) return result;
  const { resolutionCostTotal: _hidden, ...rest } = result;
  return { ...rest, items: result.items.map((complaint) => redactComplaint(complaint, audience)) };
}

/** Campos que solo el Dueño puede indicar al crear una queja o solicitud; el vendedor no los envía. */
export function ownerOnlyInputErrors(input, fields) {
  return fields.filter((field) => {
    const value = input?.[field];
    return value !== undefined && value !== null && value !== '' && value !== 0;
  });
}
