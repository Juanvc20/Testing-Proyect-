import { adminApi } from './adminApi.js';
import { requireElement, setFields } from './dom.js';
import { formatMoney } from './formatters.js';
import { createKeyedRows } from './keyedRows.js';
import { createVehicleDialog } from './vehicleDialog.js';

const SEARCH_FIELDS = Object.freeze(['sku', 'brand', 'model', 'year']);
const SOLD_ROW_CLASS = 'fila--vendido';
const SOLD_STATUS = 'vendido';
const MILEAGE_FORMAT = new Intl.NumberFormat('es-US');

/** ¿El vehículo pasa el buscador y el filtro de estado? Función pura. */
export function matchesVehicleFilter(vehicle, { query, status }) {
  if (status && vehicle.status !== status) return false;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return SEARCH_FIELDS.some((field) => String(vehicle[field] ?? '').toLowerCase().includes(needle));
}

/** Nombre accesible de cada botón de fila: su texto visible más el vehículo ("Editar Toyota Corolla"). */
function nameRowControls(row, vehicle) {
  const label = `${vehicle.brand} ${vehicle.model} ${vehicle.year}`;
  for (const button of row.querySelectorAll('[data-action]')) {
    button.setAttribute('aria-label', `${button.textContent.trim()} ${label}`);
  }
  requireElement(row, '[data-admin-vehicle-status]').setAttribute('aria-label', `Estado de ${label}`);
}

/** Vista Vehículos: tabla de vehículos usados con búsqueda, alta, edición, cambio de estado y baja. */
export function mountVehiclesView(root, { toast, confirmAction }) {
  const view = requireElement(root, '[data-admin-view="vehiculos"]');
  const search = requireElement(view, '[data-admin-vehicles-search]');
  const statusFilter = requireElement(view, '[data-admin-vehicles-status-filter]');
  const body = requireElement(view, '[data-admin-vehicles-body]');
  const template = requireElement(view, 'template[data-admin-vehicle-row]');
  const emptyState = requireElement(view, '[data-admin-empty="vehiculos"]');
  const newButton = requireElement(view, '[data-action="vehicle-new"]');

  let vehicles = new Map();

  const fillRow = (row, vehicle) => {
    row.dataset.sku = vehicle.sku;
    setFields(row, {
      sku: vehicle.sku, brand: vehicle.brand, model: vehicle.model, year: vehicle.year,
      mileage: `${MILEAGE_FORMAT.format(vehicle.mileage)} mi`, price: formatMoney(vehicle.price),
    });
    requireElement(row, '[data-admin-vehicle-status]').value = vehicle.status;
    row.classList.toggle(SOLD_ROW_CLASS, vehicle.status === SOLD_STATUS);
    nameRowControls(row, vehicle);
  };
  const table = createKeyedRows({ body, template, keyOf: (vehicle) => vehicle.sku, fill: fillRow });

  const repaint = () => {
    const visible = [...vehicles.values()].filter((vehicle) => matchesVehicleFilter(vehicle, {
      query: search.value, status: statusFilter.value,
    }));
    table.sync(visible);
    emptyState.hidden = visible.length > 0;
  };

  const upsert = (vehicle) => {
    vehicles = new Map(vehicles).set(vehicle.sku, vehicle);
    repaint();
  };

  const dialog = createVehicleDialog(root, { toast, onSaved: upsert });

  const deleteVehicle = async (vehicle) => {
    const confirmed = await confirmAction(`¿Eliminar ${vehicle.brand} ${vehicle.model} ${vehicle.year} (${vehicle.sku})? Esta acción no se puede deshacer.`);
    if (!confirmed) return;
    await adminApi.deleteUsedVehicle(vehicle.sku);
    vehicles = new Map([...vehicles].filter(([sku]) => sku !== vehicle.sku));
    repaint();
    search.focus(); // la fila con foco desaparece: el foco pasa al buscador
    toast(`Vehículo ${vehicle.sku} eliminado`);
  };

  const ACTIONS = {
    'vehicle-edit': (vehicle) => dialog.openEdit(vehicle),
    'vehicle-delete': deleteVehicle,
  };

  const reportFailure = (what, sku, error) => {
    console.error(`Falló ${what} sobre ${sku}:`, error);
    toast(error.message, { error: true });
  };

  body.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    const handler = button && ACTIONS[button.dataset.action];
    const sku = button?.closest('[data-sku]')?.dataset.sku;
    const vehicle = sku ? vehicles.get(sku) : null;
    if (!handler || !vehicle) return;
    try {
      await handler(vehicle);
    } catch (error) {
      reportFailure(button.dataset.action, sku, error);
    }
  });

  body.addEventListener('change', async (event) => {
    const select = event.target.closest('[data-admin-vehicle-status]');
    const sku = select?.closest('[data-sku]')?.dataset.sku;
    const vehicle = sku ? vehicles.get(sku) : null;
    if (!select || !vehicle) return;
    try {
      const updated = await adminApi.changeUsedVehicleStatus(sku, select.value);
      upsert(updated);
      toast(`Vehículo ${sku}: ${updated.status}`);
    } catch (error) {
      select.value = vehicle.status; // la API rechazó el cambio: se vuelve al estado anterior
      reportFailure('el cambio de estado', sku, error);
    }
  });

  newButton.addEventListener('click', () => dialog.openCreate());
  search.addEventListener('input', repaint);
  statusFilter.addEventListener('change', repaint);

  return {
    /** Vuelve a pedir la lista completa (carga inicial, evento en vivo o reconexión). */
    async reload() {
      try {
        const { items } = await adminApi.usedVehicles();
        vehicles = new Map(items.map((vehicle) => [vehicle.sku, vehicle]));
        repaint();
      } catch (error) {
        console.error('No se pudieron cargar los vehículos usados:', error);
        toast(error.message, { error: true });
      }
    },
  };
}
