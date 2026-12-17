/**
 * Lotes de vehículos de ejemplo que se añaden UNA sola vez a bases ya existentes.
 *
 * El seed declara cada lote en `meta.vehicleBatches` (`{ idDelLote: [sku, …] }`). El almacén guarda en su `meta`
 * qué lotes ya aplicó (`seedVehicleBatches`). Al arrancar, por cada lote sin aplicar se añaden los vehículos
 * del seed cuyo sku no exista y el lote se marca como aplicado: así un vehículo que el Dueño borre después
 * no vuelve en el siguiente arranque. Es una función pura: no toca disco ni modifica sus argumentos.
 */
export const APPLIED_BATCHES_META = 'seedVehicleBatches';

const SKU_PATTERN = /^([A-Z]+)-(\d+)$/;

/**
 * @param {{ vehicles: object[], counters: Record<string, number>, applied: string[], seed: object|null }} state
 * @returns {{ toAdd: object[], counters: Record<string, number>, applied: string[] } | null} `null` si no hay lotes pendientes.
 */
export function planVehicleBatches({ vehicles, counters, applied, seed }) {
  const batches = seed?.meta?.vehicleBatches ?? {};
  const pending = Object.keys(batches).filter((id) => !applied.includes(id));
  if (pending.length === 0) return null;

  const bySku = new Map((seed.usedVehicles ?? []).map((vehicle) => [vehicle.sku, vehicle]));
  const known = new Set(vehicles.map((vehicle) => vehicle.sku));
  const nextCounters = { ...counters };
  const toAdd = [];
  for (const id of pending) {
    for (const sku of batches[id]) {
      if (known.has(sku) || !bySku.has(sku)) continue;
      known.add(sku);
      toAdd.push(structuredClone(bySku.get(sku)));
      const [, prefix, digits] = SKU_PATTERN.exec(sku) ?? [];
      if (prefix) nextCounters[prefix] = Math.max(nextCounters[prefix] ?? 0, Number(digits));
    }
  }
  return { toAdd, counters: nextCounters, applied: [...applied, ...pending] };
}
