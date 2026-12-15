import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOptionalEnvFile } from './envFile.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

// Sobre el uso de `||` en este archivo: en variables de entorno una cadena vacía (`PORT=`) debe contar
// como ausente y tomar el valor por defecto, cosa que `??` no hace. Por eso es a propósito.
// El .env (si existe) se carga antes de leer cualquier variable. No pisa las ya definidas.
export const envFilePath = process.env.ENV_FILE || path.join(root, '.env');
loadOptionalEnvFile(envFilePath);

const dataFile = process.env.DATA_FILE || path.join(root, 'server', 'data', 'db.json');

export const config = Object.freeze({
  port: Number(process.env.PORT) || 3000,
  // Número de proxies de confianza delante del servidor (0 = ninguno). En Render: TRUST_PROXY=1.
  trustProxy: Number(process.env.TRUST_PROXY) || false,
  dataFile,
  // Con DATABASE_URL los datos viven en PostgreSQL; sin ella, en el archivo JSON (modo local).
  databaseUrl: process.env.DATABASE_URL || null,
  // Sesiones cerradas (solo jti y caducidad). Por defecto, al lado de DATA_FILE.
  revokedFile: process.env.REVOKED_FILE || path.join(path.dirname(dataFile), 'revoked-sessions.json'),
  seedFile: path.join(root, 'server', 'data', 'seed.json'),
  clientDir: path.join(root, 'client'),
  admin: Object.freeze({
    adminEmail: process.env.ADMIN_EMAIL,
    passwordHash: process.env.ADMIN_PASSWORD_HASH,
    sessionSecret: process.env.SESSION_SECRET,
  }),
});
