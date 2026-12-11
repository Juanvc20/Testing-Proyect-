import { config } from './config.js';
import { JsonStore } from './repositories/jsonStore.js';
import { createApp } from './app.js';

const store = await new JsonStore({ filePath: config.dataFile }).load({ seedFile: config.seedFile });
const app = createApp({ store, clientDir: config.clientDir, admin: { ...config.admin, revokedFile: config.revokedFile }, trustProxy: config.trustProxy });

app.listen(config.port, () => {
  console.log(`AutoCore listo en http://localhost:${config.port}`);
  if (!config.admin.adminEmail || !config.admin.passwordHash) {
    console.warn('Administrador sin configurar: ejecuta npm run admin:setup');
  }
});
