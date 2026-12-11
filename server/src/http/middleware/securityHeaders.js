const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
});

/** Cabeceras de seguridad básicas en todas las respuestas. */
export function securityHeaders(req, res, next) {
  res.set(SECURITY_HEADERS);
  next();
}
