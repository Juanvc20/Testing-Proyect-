import { adminApi } from './adminApi.js';
import { requireElement, showError, clearError, withBusyForm } from './dom.js';

const TEXT_FIELDS = Object.freeze(['brand', 'model', 'description', 'status']);
const NUMBER_FIELDS = Object.freeze(['year', 'mileage', 'price']);
const DEFAULT_STATUS = 'disponible';
const TITLE_NEW = 'Nuevo vehículo';
const TITLE_EDIT = 'Editar vehículo';

/** Convierte lo escrito en el formulario en el cuerpo que espera la API. Los números vacíos quedan en null (el servidor responde 400). */
export function readVehicleForm(values) {
  const vehicle = {};
  for (const field of TEXT_FIELDS) vehicle[field] = String(values[field] ?? '').trim();
  for (const field of NUMBER_FIELDS) {
    const text = String(values[field] ?? '').trim();
    vehicle[field] = text === '' ? null : Number(text);
  }
  return vehicle;
}

/**
 * Diálogo de alta y edición de vehículos usados.
 * Devuelve `{ openCreate, openEdit(vehicle) }`; tras guardar llama a `onSaved(vehicle)`.
 */
export function createVehicleDialog(root, { toast, onSaved }) {
  const dialog = requireElement(root, '[data-admin-vehicle-dialog]');
  const form = requireElement(dialog, '[data-admin-vehicle-form]');
  const title = requireElement(dialog, '[data-admin-form-title]');
  const errorBox = requireElement(dialog, '[data-admin-form-error]');
  const closeButton = requireElement(dialog, '[data-action="dialog-close"]');
  const field = (name) => requireElement(form, `[name="${name}"]`);

  let editingSku = null;

  const open = (vehicle) => {
    editingSku = vehicle?.sku ?? null;
    form.reset();
    field('status').value = DEFAULT_STATUS;
    if (vehicle) {
      for (const name of [...TEXT_FIELDS, ...NUMBER_FIELDS]) field(name).value = vehicle[name] ?? '';
    }
    title.textContent = editingSku ? `${TITLE_EDIT} ${editingSku}` : TITLE_NEW;
    clearError(errorBox);
    dialog.showModal();
    field('brand').focus();
  };

  const save = async () => {
    const body = readVehicleForm(Object.fromEntries(new FormData(form)));
    const saved = editingSku
      ? await adminApi.updateUsedVehicle(editingSku, body)
      : await adminApi.createUsedVehicle(body);
    dialog.close();
    onSaved(saved);
    toast(editingSku ? `Vehículo ${saved.sku} actualizado` : `Vehículo ${saved.sku} creado`);
  };

  closeButton.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(errorBox);
    try {
      await withBusyForm(form, save);
    } catch (error) {
      console.error(`No se pudo guardar el vehículo ${editingSku ?? ''}:`, error);
      showError(errorBox, error.message);
    }
  });

  return { openCreate: () => open(null), openEdit: (vehicle) => open(vehicle) };
}
