import { promises as fs } from 'node:fs';
import { config } from '../config.js';

/** Reinicia la base de datos con los datos semilla. Borra lo que haya en db.json. */
await fs.copyFile(config.seedFile, config.dataFile);
console.log(`Base de datos reiniciada desde ${config.seedFile}`);
