import { load, save } from './storage.js';

/** "Mi vehículo": el auto que el cliente eligió, para filtrar piezas compatibles en toda la tienda. */
const KEY = 'autocore.vehicle';

export const getVehicle = () => load(KEY, null);
export const setVehicle = (v) => save(KEY, v);
export const clearVehicle = () => save(KEY, null);
export const vehicleLabel = (v) => (v ? [v.brand, v.model, v.year].filter(Boolean).join(' ') : '');
