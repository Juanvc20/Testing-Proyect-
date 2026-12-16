import { CATEGORIES, UNIVERSAL_BRAND, fitsVehicle, toPartView, toPublicPartView } from '../domain/part.js';
import { ValidationError } from '../domain/errors.js';
import { AUDIENCES } from '../domain/roles.js';
import { redactPart, SELLER_HIDDEN_PART_FIELDS } from '../domain/redaction.js';

const PUBLIC_SORTABLE = ['sku', 'name', 'brand', 'category', 'condition', 'origin', 'stock', 'price'];
const INTERNAL_SORTABLE = ['cost', 'margin', 'stockValue', 'supplier'];
const SORTABLE = new Set([...PUBLIC_SORTABLE, ...INTERNAL_SORTABLE]);
const PUBLIC_STATUSES = new Set(['almacen', 'transito']);

/**
 * Audiencia de una consulta: `audience` ('public' | 'seller' | 'owner') manda; `admin: true` equivale a 'owner'.
 * El público recibe la vista pública; el vendedor la de administrador sin costo, margen ni proveedor.
 */
const audienceFrom = ({ admin = false, audience } = {}) => audience ?? (admin ? AUDIENCES.OWNER : AUDIENCES.PUBLIC);

/**
 * Búsqueda en el catálogo: filtros, orden y datos para los selectores de la tienda.
 * Sin sesión, devuelve la vista pública y no permite consultas que revelen campos internos;
 * con rol de vendedor tampoco se puede ordenar ni buscar por lo que no ve (costo, margen, proveedor).
 */
export class CatalogService {
  constructor({ parts }) { this.parts = parts; }

  search(filters = {}, options = {}) {
    const audience = audienceFrom(options);
    if (audience === AUDIENCES.PUBLIC) assertPublicQuery(filters);
    if (audience === AUDIENCES.SELLER) assertSellerQuery(filters);
    const f = normalizeFilters(filters);
    const items = this.parts.findAll()
      .filter((p) => matches(p, f, { admin: audience === AUDIENCES.OWNER }))
      .map(viewFor(audience))
      .sort(comparator(f.sort, f.dir));
    return { total: items.length, items };
  }

  getPart(sku, options = {}) {
    return viewFor(audienceFrom(options))(this.parts.getById(sku));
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

function viewFor(audience) {
  if (audience === AUDIENCES.OWNER) return toPartView;
  if (audience === AUDIENCES.SELLER) return (part) => redactPart(toPartView(part), audience);
  return toPublicPartView;
}

/** El vendedor no ve costo, margen ni proveedor: ordenar por ellos permitiría inferirlos. */
function assertSellerQuery(q) {
  if (SELLER_HIDDEN_PART_FIELDS.includes(q.sort)) {
    throw new ValidationError('La consulta no es válida', [`no se puede ordenar por ${q.sort}`]);
  }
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
