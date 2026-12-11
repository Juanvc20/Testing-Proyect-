import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { envFilePath } from '../config.js';
import { hashPassword, MIN_PASSWORD_LENGTH } from '../services/passwordHasher.js';
import { readTextIfExists, readEnvEntry, upsertEnvEntries } from '../envFile.js';

const SESSION_SECRET_BYTES = 32;
const EMAIL_PATTERN = /^[^\s@#"'=]+@[^\s@#"'=]+\.[^\s@#"'=]+$/;
const ENV_FILE_MODE = 0o600; // solo lectura/escritura del dueño (en sistemas POSIX)

/**
 * Configura al administrador: pide correo y contraseña (sin eco) y escribe
 * ADMIN_EMAIL, ADMIN_PASSWORD_HASH y SESSION_SECRET (si falta) en el .env.
 * Está pensado para que lo ejecute el dueño en su terminal: `npm run admin:setup`.
 */
async function main() {
  const prompt = createPrompt();
  try {
    const email = await askEmail(prompt);
    const password = await askPassword(prompt);
    const content = await readTextIfExists(envFilePath);
    // || a propósito: un SESSION_SECRET vacío en el .env cuenta como ausente y se genera uno.
    const sessionSecret = readEnvEntry(content, 'SESSION_SECRET') || randomBytes(SESSION_SECRET_BYTES).toString('hex');
    const updated = upsertEnvEntries(content, {
      ADMIN_EMAIL: email,
      ADMIN_PASSWORD_HASH: await hashPassword(password),
      SESSION_SECRET: sessionSecret,
    });
    await fs.writeFile(envFilePath, updated, { encoding: 'utf8', mode: ENV_FILE_MODE });
    console.log(`Administrador configurado en ${envFilePath}. Reinicia el servidor para aplicar el cambio.`);
  } finally {
    prompt.close();
  }
}

async function askEmail(prompt) {
  const email = (await prompt.ask('Correo del administrador: ')).trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new Error('El correo no es válido');
  return email;
}

async function askPassword(prompt) {
  const password = await prompt.ask(`Contraseña (mínimo ${MIN_PASSWORD_LENGTH} caracteres): `, { hidden: true });
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres`);
  const repeated = await prompt.ask('Repite la contraseña: ', { hidden: true });
  if (repeated !== password) throw new Error('Las contraseñas no coinciden');
  return password;
}

/** Entrada por líneas; con `hidden` no se muestra lo que se escribe ni se imprime la respuesta. */
function createPrompt() {
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!muted) process.stdout.write(chunk, encoding);
      done();
    },
  });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
  const lines = rl[Symbol.asyncIterator]();

  return {
    async ask(question, { hidden = false } = {}) {
      process.stdout.write(question);
      muted = hidden;
      const { value, done } = await lines.next();
      muted = false;
      if (hidden) process.stdout.write('\n');
      if (done) throw new Error('No se recibió respuesta: la entrada se cerró');
      return value;
    },
    close: () => rl.close(),
  };
}

main().catch((error) => {
  console.error(`No se pudo configurar al administrador: ${error.message}`);
  process.exitCode = 1;
});
