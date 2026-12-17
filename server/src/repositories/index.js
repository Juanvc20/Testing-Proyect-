import { CollectionRepository } from './collectionRepository.js';

/**
 * Crea todos los repositorios sobre un mismo store.
 * Para pasar a SQL basta con devolver aquí otras implementaciones con los mismos métodos.
 */
export function createRepositories(store) {
  return {
    parts: new CollectionRepository(store, { collection: 'parts', key: 'sku', label: 'La pieza' }),
    orders: new CollectionRepository(store, { collection: 'orders', label: 'El pedido', idPrefix: 'PD' }),
    complaints: new CollectionRepository(store, { collection: 'complaints', label: 'La queja', idPrefix: 'QJ' }),
    requests: new CollectionRepository(store, { collection: 'requests', label: 'El pedido de cliente', idPrefix: 'SC' }),
    movements: new CollectionRepository(store, { collection: 'movements', label: 'El movimiento', idPrefix: 'MV' }),
    usedVehicles: new CollectionRepository(store, { collection: 'usedVehicles', key: 'sku', label: 'El vehículo', idPrefix: 'VH' }),
    users: new CollectionRepository(store, { collection: 'users', label: 'El usuario', idPrefix: 'US' }),
    customers: new CollectionRepository(store, { collection: 'customers', label: 'El cliente', idPrefix: 'CL' }),
    vehicleRequests: new CollectionRepository(store, { collection: 'vehicleRequests', label: 'La solicitud', idPrefix: 'SV' }),
    store,
  };
}
