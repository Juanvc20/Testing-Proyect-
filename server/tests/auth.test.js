import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hashPassword, verifyPassword, isPasswordHash, MIN_PASSWORD_LENGTH } from '../src/services/passwordHasher.js';
import { signSession, readSession, SESSION_TTL_SECONDS } from '../src/services/sessionToken.js';
import { LoginRateLimiter, MAX_FAILED_ATTEMPTS, ATTEMPT_WINDOW_MS } from '../src/services/loginRateLimiter.js';
import { AuthService } from '../src/services/authService.js';
import { parseCookies, buildSessionCookie, buildClearedSessionCookie } from '../src/http/middleware/session.js';
import { upsertEnvEntries, readEnvEntry } from '../src/envFile.js';
import { ValidationError, UnauthorizedError, TooManyRequestsError, ServiceUnavailableError } from '../src/domain/errors.js';
import { createTestAdmin } from './testKit.js';

const randomSecret = () => randomBytes(16).toString('hex');
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

describe('Contraseñas con scrypt', () => {
  test('el hash usa sal aleatoria y verifica la contraseña correcta', async () => {
    const password = randomSecret();
    const [a, b] = await Promise.all([hashPassword(password), hashPassword(password)]);
    assert.notEqual(a, b, 'cada hash lleva su propia sal');
    assert.match(a, /^scrypt\$16384\$8\$1\$[0-9a-f]+\$[0-9a-f]+$/);
    assert.equal(await verifyPassword(password, a), true);
    assert.equal(await verifyPassword(`${password}x`, a), false);
  });

  test('un hash malformado nunca coincide y no lanza', async () => {
    const hash = await hashPassword(randomSecret());
    for (const bad of ['', 'abc', 'scrypt$1$2$3', hash.replace('scrypt', 'bcrypt'), `${hash}$extra`, hash.slice(0, -1), undefined, null]) {
      assert.equal(isPasswordHash(bad), false, String(bad));
      assert.equal(await verifyPassword('lo-que-sea', bad), false);
    }
    assert.equal(isPasswordHash(hash), true);
  });

  test('rechaza contraseñas más cortas que el mínimo', async () => {
    await assert.rejects(hashPassword('x'.repeat(MIN_PASSWORD_LENGTH - 1)), /al menos/);
  });
});

describe('Sesión firmada', () => {
  test('firma y lee una sesión vigente', () => {
    const secret = randomSecret();
    const token = signSession(secret, { email: 'a@b.test', now: NOW });
    const session = readSession(secret, token, NOW + 1000);
    assert.match(session.jti, /^[0-9a-f]{16}$/);
    assert.deepEqual(session, {
      email: 'a@b.test', expiresAt: NOW + SESSION_TTL_SECONDS * 1000, jti: session.jti, audience: 'admin',
    });
  });

  test('cada token es único aunque se firme en el mismo instante', () => {
    const secret = randomSecret();
    assert.notEqual(signSession(secret, { email: 'a@b.test', now: NOW }), signSession(secret, { email: 'a@b.test', now: NOW }));
  });

  test('caduca a las 8 horas', () => {
    const secret = randomSecret();
    const token = signSession(secret, { email: 'a@b.test', now: NOW });
    assert.equal(SESSION_TTL_SECONDS, 8 * 3600);
    assert.notEqual(readSession(secret, token, NOW + (SESSION_TTL_SECONDS - 1) * 1000), null);
    assert.equal(readSession(secret, token, NOW + SESSION_TTL_SECONDS * 1000), null);
  });

  test('rechaza firma alterada, payload alterado, otro secreto y basura', () => {
    const secret = randomSecret();
    const token = signSession(secret, { email: 'a@b.test', now: NOW });
    const [payload, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ email: 'otro@b.test', exp: 9_999_999_999 })).toString('base64url');
    assert.equal(readSession(secret, `${payload}.${signature.slice(0, -2)}AA`, NOW), null);
    assert.equal(readSession(secret, `${forged}.${signature}`, NOW), null);
    assert.equal(readSession(randomSecret(), token, NOW), null);
    for (const junk of ['', 'a', 'a.b', 'a.b.c', undefined, null, 42]) assert.equal(readSession(secret, junk, NOW), null);
  });
});

describe('Límite de intentos de login', () => {
  const makeLimiter = (clock) => new LoginRateLimiter({ clock });

  test('bloquea tras 5 fallos y se libera al pasar la ventana de 15 minutos', () => {
    let now = NOW;
    const limiter = makeLimiter(() => new Date(now));
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
      limiter.assertAllowed('1.1.1.1');
      limiter.recordFailure('1.1.1.1');
    }
    assert.throws(() => limiter.assertAllowed('1.1.1.1'), TooManyRequestsError);
    limiter.assertAllowed('2.2.2.2');
    now += ATTEMPT_WINDOW_MS + 1;
    limiter.assertAllowed('1.1.1.1');
  });

  test('un acierto borra los fallos del cliente', () => {
    const limiter = makeLimiter(() => new Date(NOW));
    for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i += 1) limiter.recordFailure('x');
    limiter.recordSuccess('x');
    limiter.recordFailure('x');
    limiter.assertAllowed('x');
  });
});

describe('AuthService', () => {
  const makeAuth = async (options = {}) => {
    const admin = await createTestAdmin();
    const clock = options.clock ?? (() => new Date(NOW));
    return { admin, auth: new AuthService({ ...admin.config, clock }) };
  };

  test('acepta las credenciales correctas (sin distinguir mayúsculas del correo) y emite una sesión verificable', async () => {
    const { admin, auth } = await makeAuth();
    const { email, token } = await auth.login({ email: ` ${admin.email.toUpperCase()} `, password: admin.password }, 'ip');
    assert.equal(email, admin.email);
    assert.equal(auth.verifySession(token), admin.email);
  });

  test('correo o contraseña erróneos dan el mismo error', async () => {
    const { admin, auth } = await makeAuth();
    const wrongPassword = await auth.login({ email: admin.email, password: 'incorrecta' }, 'ip').catch((e) => e);
    const wrongEmail = await auth.login({ email: 'otro@prueba.test', password: admin.password }, 'ip').catch((e) => e);
    assert.ok(wrongPassword instanceof UnauthorizedError);
    assert.ok(wrongEmail instanceof UnauthorizedError);
    assert.equal(wrongPassword.message, 'Credenciales incorrectas');
    assert.equal(wrongEmail.message, wrongPassword.message);
  });

  test('exige correo y contraseña como texto', async () => {
    const { auth } = await makeAuth();
    for (const body of [undefined, {}, { email: 'a@b.test' }, { email: 1, password: 2 }, { email: '', password: 'x' }]) {
      await assert.rejects(auth.login(body, 'ip'), ValidationError);
    }
  });

  test('sin configurar responde "no configurado" y no crea sesiones', async () => {
    const auth = new AuthService({ clock: () => new Date(NOW) });
    assert.equal(auth.isConfigured(), false);
    await assert.rejects(auth.login({ email: 'a@b.test', password: 'x' }, 'ip'), ServiceUnavailableError);
    assert.equal(auth.verifySession(signSession('cualquiera', { email: 'a@b.test', now: NOW })), null);
  });

  test('un hash malformado cuenta como administrador sin configurar', () => {
    const auth = new AuthService({ adminEmail: 'a@b.test', passwordHash: 'no-es-un-hash' });
    assert.equal(auth.isConfigured(), false);
  });

  test('tras 5 fallos bloquea incluso la contraseña correcta', async () => {
    const { admin, auth } = await makeAuth();
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
      await assert.rejects(auth.login({ email: admin.email, password: 'incorrecta' }, 'ip'), UnauthorizedError);
    }
    await assert.rejects(auth.login({ email: admin.email, password: admin.password }, 'ip'), TooManyRequestsError);
    await auth.login({ email: admin.email, password: admin.password }, 'otra-ip');
  });

  test('la sesión caduca y no sirve con otro secreto ni si cambia el administrador', async () => {
    let now = NOW;
    const { admin, auth } = await makeAuth({ clock: () => new Date(now) });
    const { token } = await auth.login({ email: admin.email, password: admin.password }, 'ip');
    const otherSecret = new AuthService({ ...admin.config, sessionSecret: randomSecret() });
    const otherAdmin = new AuthService({ ...admin.config, adminEmail: 'nuevo@prueba.test' });
    assert.equal(otherSecret.verifySession(token), null);
    assert.equal(otherAdmin.verifySession(token), null);
    now += SESSION_TTL_SECONDS * 1000;
    assert.equal(auth.verifySession(token), null);
  });

  test('logout revoca el token hasta su caducidad y se purga solo; no afecta a otras sesiones', async () => {
    let now = NOW;
    const { admin, auth } = await makeAuth({ clock: () => new Date(now) });
    const first = await auth.login({ email: admin.email, password: admin.password }, 'a');
    const second = await auth.login({ email: admin.email, password: admin.password }, 'b');
    auth.logout(first.token);
    auth.logout(first.token); // idempotente
    auth.logout('basura');
    assert.equal(auth.verifySession(first.token), null);
    assert.equal(auth.verifySession(second.token), admin.email);
    now += SESSION_TTL_SECONDS * 1000;
    auth.logout(second.token); // dispara la purga de revocaciones caducadas
    assert.equal(auth.verifySession(first.token), null, 'caducado de todos modos');
  });

  test('con revokedFile, el logout sobrevive a un reinicio y solo guarda jti y caducidad', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'autocore-auth-'));
    const revokedFile = path.join(dir, 'revoked.json');
    try {
      const admin = await createTestAdmin();
      const options = { ...admin.config, revokedFile, clock: () => new Date(NOW) };
      const before = new AuthService(options);
      const first = await before.login({ email: admin.email, password: admin.password }, 'a');
      const second = await before.login({ email: admin.email, password: admin.password }, 'b');
      await before.logout(first.token);
      await before.logout(first.token); // idempotente

      const saved = readFileSync(revokedFile, 'utf8');
      assert.equal(saved.includes(first.token), false);
      assert.equal(saved.includes(admin.config.sessionSecret), false);
      const { revoked } = JSON.parse(saved);
      assert.equal(revoked.length, 1);
      assert.deepEqual(Object.keys(revoked[0]).sort(), ['expiresAt', 'jti']);
      assert.deepEqual(readdirSync(dir), ['revoked.json'], 'sin archivos temporales');

      const afterRestart = new AuthService(options);
      assert.equal(afterRestart.verifySession(first.token), null);
      assert.equal(afterRestart.verifySession(second.token), admin.email);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('las revocaciones caducadas se podan al cargar y al escribir', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'autocore-auth-'));
    const revokedFile = path.join(dir, 'revoked.json');
    try {
      writeFileSync(revokedFile, JSON.stringify({ revoked: [
        { jti: 'vieja', expiresAt: NOW - 1 },
        { jti: 'vigente', expiresAt: NOW + 60_000 },
        { jti: 7, expiresAt: NOW + 60_000 },
      ] }));
      let now = NOW;
      const admin = await createTestAdmin();
      const auth = new AuthService({ ...admin.config, revokedFile, clock: () => new Date(now) });
      const { token } = await auth.login({ email: admin.email, password: admin.password }, 'a');
      await auth.logout(token);
      assert.deepEqual(JSON.parse(readFileSync(revokedFile, 'utf8')).revoked.map((entry) => entry.jti).filter((jti) => jti === 'vieja'), []);
      assert.equal(JSON.parse(readFileSync(revokedFile, 'utf8')).revoked.length, 2, 'queda la vigente y la nueva');

      now += 120_000;
      const later = await auth.login({ email: admin.email, password: admin.password }, 'b');
      await auth.logout(later.token);
      const jtis = JSON.parse(readFileSync(revokedFile, 'utf8')).revoked.map((entry) => entry.jti);
      assert.equal(jtis.includes('vigente'), false, 'al escribir se poda lo caducado');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('un archivo de revocaciones dañado impide arrancar con un error claro', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'autocore-auth-'));
    const revokedFile = path.join(dir, 'revoked.json');
    try {
      writeFileSync(revokedFile, '{no es json');
      assert.throws(() => new AuthService({ revokedFile }), /sesiones revocadas está dañado/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('onRevoked avisa con el jti de la sesión cerrada y permite darse de baja', async () => {
    const { admin, auth } = await makeAuth();
    const { token } = await auth.login({ email: admin.email, password: admin.password }, 'ip');
    const { jti } = auth.sessionOf(token);
    const heard = [];
    const unsubscribe = auth.onRevoked((id) => heard.push(id));
    await auth.logout(token);
    await auth.logout(token);
    assert.deepEqual(heard, [jti]);
    assert.equal(auth.sessionOf(token), null);
    unsubscribe();
    const other = await auth.login({ email: admin.email, password: admin.password }, 'ip2');
    await auth.logout(other.token);
    assert.deepEqual(heard, [jti]);
  });
  test('el límite de intentos informa cuánto esperar (Retry-After)', async () => {
    const { admin, auth } = await makeAuth();
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) await assert.rejects(auth.login({ email: admin.email, password: 'mala' }, 'ip'), UnauthorizedError);
    const error = await auth.login({ email: admin.email, password: 'mala' }, 'ip').catch((e) => e);
    assert.ok(error instanceof TooManyRequestsError);
    assert.equal(error.retryAfterSeconds, ATTEMPT_WINDOW_MS / 1000);
  });

  test('sin SESSION_SECRET genera uno aleatorio por proceso', async () => {
    const admin = await createTestAdmin();
    const config = { adminEmail: admin.config.adminEmail, passwordHash: admin.config.passwordHash };
    const a = new AuthService(config);
    const b = new AuthService(config);
    const { token } = await a.login({ email: admin.email, password: admin.password }, 'ip');
    assert.equal(a.verifySession(token), admin.email);
    assert.equal(b.verifySession(token), null);
  });
});

describe('Cookie de sesión', () => {
  test('lleva HttpOnly, SameSite=Strict, Path=/, 8 horas y Secure solo en HTTPS', () => {
    const plain = buildSessionCookie('tok', { secure: false });
    assert.match(plain, /^autocore_admin=tok; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/);
    assert.ok(buildSessionCookie('tok', { secure: true }).endsWith('; Secure'));
  });

  test('la cookie de cierre expira de inmediato', () => {
    assert.match(buildClearedSessionCookie({ secure: false }), /^autocore_admin=; .*Max-Age=0/);
  });

  test('parseCookies lee varios pares y tolera valores raros', () => {
    const cookies = parseCookies('a=1; autocore_admin=abc%2Edef; sinvalor; b=%E0%A4%A');
    assert.equal(cookies.get('a'), '1');
    assert.equal(cookies.get('autocore_admin'), 'abc.def');
    assert.equal(cookies.has('sinvalor'), false);
    assert.equal(cookies.get('b'), '%E0%A4%A');
  });
});

describe('Archivo .env', () => {
  test('añade las variables nuevas y actualiza las existentes sin tocar el resto', () => {
    const before = '# comentario\nPORT=3000\nADMIN_EMAIL=viejo@x.test\n';
    const after = upsertEnvEntries(before, { ADMIN_EMAIL: 'nuevo@x.test', SESSION_SECRET: 'abc' });
    assert.equal(after, '# comentario\nPORT=3000\nADMIN_EMAIL=nuevo@x.test\nSESSION_SECRET=abc\n');
    assert.equal(before.includes('viejo'), true, 'no muta la entrada');
    assert.equal(upsertEnvEntries('', { A: '1' }), 'A=1\n');
  });

  test('lee el valor de una variable o undefined', () => {
    assert.equal(readEnvEntry('A=1\nSESSION_SECRET=zzz\n', 'SESSION_SECRET'), 'zzz');
    assert.equal(readEnvEntry('A=1\n', 'SESSION_SECRET'), undefined);
  });
});
