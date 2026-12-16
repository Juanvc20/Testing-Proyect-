import { adminApi } from './adminApi.js';
import { requireElement, setFields, markLowStock, fillSelectIfEmpty } from './dom.js';
import { formatMoney } from './formatters.js';
import { createKeyedRows } from './keyedRows.js';
import { createPartDialog } from './partDialog.js';
import { createStockDialog } from './stockDialog.js';
import { applyRoleVisibility, ROLES } from './roles.js';

const LIVE_FLASH_KINDS = new Set(['stock', 'price', 'updated']);
const ALL_CATEGORIES_LABEL = 'Todas las categorías';
const SEARCH_FIELDS = Object.freeze(['sku', 'name', 'brand', 'category', 'oem']);

/** ¿La pieza pasa el buscador y el filtro de categoría? Función pura. */
export function matchesInventoryFilter(part, { query, category }) {
  if (category && part.category !== category) return false;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return SEARCH_FIELDS.some((field) => String(part[field] ?? '').toLowerCase().includes(needle));
}

/** Nombre accesible de cada botón de fila: su texto visible más la pieza ("Editar Pastillas…"). */
function nameRowButtons(row, partName) {
  for (const button of row.querySelectorAll('[data-action]')) {
    button.setAttribute('aria-label', `${button.textContent.trim()} ${partName}`);
  }
}

/** Vista Inventario: tabla filtrable con alta, edición, baja y movimientos de stock (solo lectura para el vendedor). */
export function mountInventoryView(root, { store, categories, toast, confirmAction, role = ROLES.OWNER }) {
  const view = requireElement(root, '[data-admin-view="inventario"]');
  const search = requireElement(view, '[data-admin-search]');
  const categoryFilter = requireElement(view, '[data-admin-filter-category]');
  const body = requireElement(view, '[data-admin-inventory-body]');
  const template = requireElement(view, 'template[data-admin-inventory-row]');
  const emptyState = requireElement(view, '[data-admin-empty="inventario"]');
  const newButton = requireElement(view, '[data-action="part-new"]');

  fillSelectIfEmpty(categoryFilter, categories);
  if (![...categoryFilter.options].some((option) => option.value === '')) {
    categoryFilter.prepend(new Option(ALL_CATEGORIES_LABEL, ''));
    categoryFilter.value = '';
  }

  const fillRow = (row, part) => {
    row.dataset.sku = part.sku;
    setFields(row, {
      sku: part.sku, name: part.name, brand: part.brand, category: part.category,
      stock: part.stock, minStock: part.minStock, price: formatMoney(part.price),
    });
    markLowStock(row, part.stock < part.minStock);
    nameRowButtons(row, part.name);
    applyRoleVisibility(row, role); // el vendedor ve el inventario en solo lectura: sin acciones por fila
  };
  const table = createKeyedRows({ body, template, keyOf: (part) => part.sku, fill: fillRow });

  const partDialog = createPartDialog(root, { categories, toast, onSaved: (part) => store.upsert(part) });
  const stockDialog = createStockDialog(root, { store, toast, onSaved: ({ part }) => store.upsert(part) });

  const visibleParts = () => store.list().filter((part) => matchesInventoryFilter(part, {
    query: search.value, category: categoryFilter.value,
  }));
  const repaint = () => {
    const parts = visibleParts();
    table.sync(parts);
    emptyState.hidden = parts.length > 0;
  };

  const deletePart = async (part) => {
    const confirmed = await confirmAction(`¿Eliminar ${part.name} (${part.sku})? Esta acción no se puede deshacer.`);
    if (!confirmed) return;
    await adminApi.deletePart(part.sku);
    store.remove(part.sku);
    search.focus(); // la fila con foco desaparece: el foco pasa al buscador
    toast(`Pieza ${part.sku} eliminada`);
  };

  const ACTIONS = {
    'stock-adjust': (part) => stockDialog.open(part),
    'part-edit': (part) => partDialog.openEdit(part),
    'part-delete': deletePart,
  };

  body.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    const handler = button && ACTIONS[button.dataset.action];
    const sku = button?.closest('[data-sku]')?.dataset.sku;
    const part = sku ? store.get(sku) : null;
    if (!handler || !part) return;
    try {
      await handler(part);
    } catch (error) {
      console.error(`Falló la acción ${button.dataset.action} sobre ${sku}:`, error);
      toast(error.message, { error: true });
    }
  });

  newButton.addEventListener('click', () => partDialog.openCreate());
  search.addEventListener('input', repaint);
  categoryFilter.addEventListener('change', repaint);

  store.subscribe(({ kind, part }) => {
    repaint();
    if (LIVE_FLASH_KINDS.has(kind) && part) table.update(part);
  });
  repaint();
}
