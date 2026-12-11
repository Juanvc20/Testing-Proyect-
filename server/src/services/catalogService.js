import { CATEGORIES, UNIVERSAL_BRAND, fitsVehicle, toPartView, toPublicPartView } from '../domain/part.js';
import { ValidationError } from '../domain/errors.js';

const PUBLIC_SORTABLE = ['sku', 'name', 'brand', 'category', 'condition', 'origin', 'stock', 'price'];
const INTERNAL_SORTABLE = ['cost', 'margin', 'stockValue', 'supplier'];
const SORTABLE = new Set([...PUBLIC_SORTABLE, ...INTERNAL_SORTABLE]);
const PUBLIC_STATUSES = new Set(['almacen', 'transito']);

/**
 * Búsqueda en el catálogo: filtros, orden y datos para los selectores de la tienda.
 * Sin `admin`, devuelve la vista pública y no permite consultas que revelen campos internos.
 */
export class CatalogService {
  constructor({ parts }) { this.parts = parts; }

  search(filters = {}, { admin = false } = {}) {
    if (!admin) assertPublicQuery(filters);
    const f = normalizeFilters(filters);
    const view = admin ? toPartView : toPublicPartView;
    const items = this.parts.findAll()
      .filter((p) => matches(p, f, { admin }))
      .map(view)
      .sort(comparator(f.sort, f.dir));
    return { total: items.length, items };
  }

  getPart(sku, { admin = false } = {}) {
    const part = this.parts.getById(sku);
    return admin ? toPartView(part) : toPublicPartView(part);
  }

  categories() {
    const all = this.parts.findAll();
    return CATEGORIES.map((name) => ({
      name,
      count: all.filter((p) => p.category === name).length,
      inStock: all.filter((p) => p.category === name && p.stock > 0).length,
    }));
  }

  /** Árbol marca → modelo → rango de años, derivado de la compatibilidad de las piezas. */
  vehicles() {
    const tree = new Map();
    for (const p of this.parts.findAll()) {
      if (p.brand === UNIVERSAL_BRAND) continue;
      if (!tree.has(p.brand)) tree.set(p.brand, new Map());
      const models = tree.get(p.brand);
      for (const m of p.models) {
        const prev = models.get(m) ?? { from: Infinity, to: -Infinity };
        models.set(m, {
          from: Math.min(prev.from, p.yearFrom ?? prev.from),
          to: Math.max(prev.to, p.yearTo ?? prev.to),
        });
      }
    }
    return [...tree.entries()]
      .sort(([a], [b]) => a.localeCompare(b, 'es'))
      .map(([brand, models]) => ({
        brand,
        models: [...models.entries()]
          .sort(([a], [b]) => a.localeCompare(b, 'es'))
          .map(([name, r]) => ({ name, years: yearRange(r) })),
      }));
  }

  origins() {
    return [...new Set(this.parts.findAll().map((p) => p.origin))].sort((a, b) => a.localeCompare(b, 'es'));
  }
}

function normalizeFilters(q) {
  const num = (v) => (v === undefined || v === '' ? null : Number(v));
  return {
    q: (q.q ?? '').toString().trim().toLowerCase(),
    category: q.category || null,
    brand: q.brand || null,
    model: q.model || null,
    year: num(q.year),
    condition: q.condition || null,
    origin: q.origin || null,
    status: q.status || null,
    minPrice: num(q.minPrice),
    maxPrice: num(q.maxPrice),
    featured: q.featured === 'true' || q.featured === true,
    sort: SORTABLE.has(q.sort) ? q.sort : 'sku',
    dir: q.dir === 'desc' ? -1 : 1,
  };
}

/** Un visitante no puede ordenar ni filtrar por campos que no ve (permitiría inferirlos). */
function assertPublicQuery(q) {
  const errors = [];
  if (INTERNAL_SORTABLE.includes(q.sort)) errors.push(`no se puede ordenar por ${q.sort}`);
  if (q.status && !PUBLIC_STATUSES.has(q.status)) errors.push(`status debe ser uno de: ${[...PUBLIC_STATUSES].join(', ')}`);
  if (errors.length) throw new ValidationError('La consulta no es válida', errors);
}

function matches(p, f, { admin }) {
  if (f.category && p.category !== f.category) return false;
  if (f.condition && p.condition !== f.condition) return false;
  if (f.origin && p.origin !== f.origin) return false;
  if (f.featured && !p.featured) return false;
  if (f.minPrice !== null && p.price < f.minPrice) return false;
  if (f.maxPrice !== null && p.price > f.maxPrice) return false;
  if (f.status && !toPartView(p).statuses.includes(f.status)) return false;
  if ((f.brand || f.model || f.year) && !fitsVehicle(p, f)) return false;
  if (f.q) {
    const searchable = [p.sku, p.oem, p.name, p.category, p.brand, p.models.join(' '), p.fitment];
    if (admin) searchable.push(p.supplier);
    const haystack = searchable.join(' ').toLowerCase();
    if (!haystack.includes(f.q)) return false;
  }
  return true;
}

function comparator(key, dir) {
  return (a, b) => {
    const x = a[key], y = b[key];
    const r = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'es');
    return r * dir;
  };
}

function yearRange({ from, to }) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
  return Array.from({ length: to - from + 1 }, (_, i) => to - i);
}
