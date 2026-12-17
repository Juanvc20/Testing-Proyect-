/**
 * Ilustraciones de piezas (una por categoría) y de vehículos usados (una por marca y modelo).
 * Solo se muestran las que existen; una categoría o un modelo nuevo se pinta sin imagen, como antes.
 */
const IMAGE_WIDTH = 640;
const IMAGE_HEIGHT = 360;

const PART_IMAGES = new Set([
  'frenos', 'motor', 'transmision', 'suspension', 'electrico',
  'carroceria', 'refrigeracion', 'interior', 'escape', 'llantas',
]);
const VEHICLE_IMAGES = new Set([
  'toyota-corolla', 'honda-cr-v', 'ford-f-150', 'nissan-sentra', 'bmw-serie-3', 'chevrolet-silverado',
  'hyundai-elantra', 'kia-sportage', 'mazda-cx-5', 'mercedes-benz-clase-c', 'volkswagen-jetta',
  'jeep-wrangler', 'dodge-ram-1500', 'mitsubishi-outlander',
]);

const slugOf = (text) => String(text)
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

const describe = (src, alt) => ({ src, alt, width: IMAGE_WIDTH, height: IMAGE_HEIGHT });

/** Imagen de la categoría de una pieza, o `null` si no hay. */
export function partImage(category) {
  const slug = slugOf(category);
  return PART_IMAGES.has(slug) ? describe(`img/parts/${slug}.png`, '') : null;
}

/** Imagen de un vehículo usado por marca y modelo, o `null` si no hay. */
export function vehicleImage({ brand, model, year }) {
  const slug = slugOf(`${brand} ${model}`);
  return VEHICLE_IMAGES.has(slug) ? describe(`img/vehicles/${slug}.png`, `Ilustración de un ${brand} ${model} ${year}`) : null;
}
