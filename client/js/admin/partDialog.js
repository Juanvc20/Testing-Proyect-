import { adminApi } from './adminApi.js';
import {
  requireElement, showError, clearError, withBusyForm, fillSelectIfEmpty,
} from './dom.js';

/** Mismas condiciones que `CONDITIONS` en server/src/domain/part.js (el servidor valida la lista). */
const PART_CONDITIONS = Object.freeze(['Nuevo', 'Usado', 'Reacondicionado']);
const TEXT_FIELDS = Object.freeze(['sku', 'oem', 'name', 'category', 'brand', 'fitment', 'condition', 'origin', 'supplier', 'location']);
const NUMBER_FIELDS = Object.freeze(['stock', 'inTransit', 'minStock', 'cost', 'price']);
const YEAR_FIELDS = Object.freeze(['yearFrom', 'yearTo']);
const MODELS_SEPARATOR = ',';
const TITLE_NEW = 'Nueva pieza';
const TITLE_EDIT = 'Editar pieza';

/** Convierte lo escrito en el formulario en el cuerpo que espera la API. Función pura. */
export function readPartForm(values) {
  const part = {};
  for (const field of TEXT_FIELDS) part[field] = String(values[field] ?? '').trim();
  for (const field of NUMBER_FIELDS) part[field] = toNumber(values[field]);
  for (const field of YEAR_FIELDS) part[field] = toOptionalNumber(values[field]);
  part.models = String(values.models ?? '').split(MODELS_SEPARATOR).map((m) => m.trim()).filter(Boolean);
  return part;
}

/**
 * Diálogo de alta y edición de piezas.
 * Devuelve `{ openCreate, openEdit(part) }`; tras guardar llama a `onSaved(part)`.
 */
export function createPartDialog(root, { categories, toast, onSaved }) {
  const dialog = requireElement(root, '[data-admin-part-dialog]');
  const form = requireElement(dialog, '[data-admin-part-form]');
  const title = requireElement(dialog, '[data-admin-form-title]');
  const errorBox = requireElement(dialog, '[data-admin-form-error]');
  const closeButton = requireElement(dialog, '[data-action="dialog-close"]');
  const field = (name) => requireElement(form, `[name="${name}"]`);

  fillSelectIfEmpty(field('category'), categories);
  fillSelectIfEmpty(field('condition'), PART_CONDITIONS);

  let editingSku = null;
  let stockWhenOpened = null;

  const open = (part) => {
    editingSku = part?.sku ?? null;
    stockWhenOpened = part?.stock ?? null;
    form.reset();
    if (part) fillForm(form, part);
    field('sku').readOnly = editingSku !== null;
    title.textContent = editingSku ? TITLE_EDIT : TITLE_NEW;
    clearError(errorBox);
    dialog.showModal();
    field(editingSku ? 'name' : 'sku').focus();
  };

  const save = async () => {
    const body = readPartForm(Object.fromEntries(new FormData(form)));
    // Al editar se envía el stock en el que se basó el formulario: si cambió mientras tanto, el servidor responde 409.
    const saved = editingSku
      ? await adminApi.updatePart(editingSku, { ...body, expectedStock: stockWhenOpened })
      : await adminApi.createPart(body);
    const message = editingSku ? `Pieza ${saved.sku} actualizada` : `Pieza ${saved.sku} creada`;
    dialog.close();
    onSaved(saved);
    toast(message);
  };

  closeButton.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(errorBox);
    try {
      await withBusyForm(form, save);
    } catch (error) {
      console.error(`No se pudo guardar la pieza ${editingSku ?? ''}:`, error);
      showError(errorBox, error.message);
    }
  });

  return { openCreate: () => open(null), openEdit: (part) => open(part) };
}

function fillForm(form, part) {
  for (const name of [...TEXT_FIELDS, ...NUMBER_FIELDS, ...YEAR_FIELDS]) {
    const input = form.elements.namedItem(name);
    if (input) input.value = part[name] ?? '';
  }
  const models = form.elements.namedItem('models');
  if (models) models.value = (part.models ?? []).join(`${MODELS_SEPARATOR} `);
}

function toNumber(value) {
  const text = String(value ?? '').trim();
  return text === '' ? 0 : Number(text);
}

function toOptionalNumber(value) {
  const text = String(value ?? '').trim();
  return text === '' ? null : Number(text);
}
