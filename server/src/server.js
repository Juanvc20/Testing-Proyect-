import { config } from './config.js';
import { JsonStore } from './repositories/jsonStore.js';
import { PostgresStore } from './repositories/postgresStore.js';
import { createPostgresDatabase } from './repositories/postgresDatabase.js';
import { createApp } from './app.js';

const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM'];

/** PostgreSQL si hay DATABASE_URL; si no, el archivo JSON. */
async function openStore() {
  if (!config.databaseUrl) {
    console.log(`Datos en archivo JSON: ${config.dataFile}`);
    return new JsonStore({ filePath: config.dataFile }).load({ seedFile: config.seedFile });
  }
  console.log('Datos en PostgreSQL (DATABASE_URL)');
  const store = new PostgresStore({ db: createPostgresDatabase(config.databaseUrl) });
  // Si ya existe un db.json anterior, sus datos se copian la primera vez que la base está vacía.
  return store.load({ seedFile: config.seedFile, importFile: config.dataFile });
}

const store = await openStore();
const app = createApp({
  store,
  clientDir: config.clientDir,
  admin: { ...config.admin, revokedFile: config.revokedFile },
  trustProxy: config.trustProxy,
});

const server = app.listen(config.port, () => {
  console.log(`AutoCore listo en http://localhost:${config.port}`);
  if (!config.admin.adminEmail || !config.admin.passwordHash) {
    console.warn('Administrador sin configurar: ejecuta npm run admin:setup');
  }
});

/** Cierra el servidor y la base de datos, para que otra instancia pueda tomar el relevo. */
function shutdown(signal) {
  console.log(`${signal} recibido: cerrando`);
  server.close(async () => {
    try {
      await store.close?.();
    } catch (error) {
      console.error('Error al cerrar el almacén:', error);
      process.exitCode = 1;
    }
    process.exit();
  });
  server.closeAllConnections();
}
for (const signal of SHUTDOWN_SIGNALS) process.once(signal, () => shutdown(signal));
