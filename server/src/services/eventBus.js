/**
 * Bus de eventos en memoria, dentro del proceso. Quien emite no sabe quién escucha.
 * Un oyente que falla no impide que los demás reciban el evento.
 */
export class EventBus {
  #listeners = new Set();

  /** Registra un oyente `({ type, payload }) => void`. Devuelve la función para darse de baja. */
  subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('El oyente debe ser una función');
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  emit(type, payload) {
    if (!type) throw new TypeError('El evento necesita un tipo');
    for (const listener of [...this.#listeners]) {
      try {
        listener({ type, payload });
      } catch (error) {
        console.error(`Falló un oyente del evento ${type}:`, error);
      }
    }
  }

  get listenerCount() { return this.#listeners.size; }
}
