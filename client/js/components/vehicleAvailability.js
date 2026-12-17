/** Por qué un vehículo no admite solicitudes de compra (texto visible, no solo color). */
export const UNAVAILABLE_REASONS = Object.freeze({
  reservado: 'Reservado: por ahora no se aceptan solicitudes de compra.',
  vendido: 'Vendido: ya no está a la venta.',
});

/** Motivo en texto, o `null` si el vehículo está disponible. */
export const unavailableReason = (status) => UNAVAILABLE_REASONS[status] ?? null;
