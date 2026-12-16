import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { PASSWORD_MIN_LENGTH } from '../domain/user.js';

const scryptAsync = promisify(scrypt);

/**
 * Formato del hash: `scrypt$N$r$p$salt$hash` (sal y hash en hexadecimal).
 * Los parámetros viajan dentro del hash, así que se pueden endurecer sin invalidar los antiguos.
 */
const HASH_PREFIX = 'scrypt';
const HASH_SEPARATOR = '$';
const COST = 16384; // N: coste de CPU y memoria (2^14)
const BLOCK_SIZE = 8; // r
const PARALLELISM = 1; // p
const KEY_BYTES = 64;
const SALT_BYTES = 16;
const MEMORY_LIMIT_FACTOR = 256; // maxmem = 128 * N * r * 2, con margen
const HEX_PATTERN = /^[0-9a-f]+$/;

export const MIN_PASSWORD_LENGTH = PASSWORD_MIN_LENGTH;

/** Devuelve el hash de la contraseña, con sal aleatoria. */
export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres`);
  }
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(password, salt, { cost: COST, blockSize: BLOCK_SIZE, parallelism: PARALLELISM, keyBytes: KEY_BYTES });
  return [HASH_PREFIX, COST, BLOCK_SIZE, PARALLELISM, salt.toString('hex'), key.toString('hex')].join(HASH_SEPARATOR);
}

/** ¿Tiene el texto la forma de un hash que este módulo sabe verificar? */
export function isPasswordHash(value) {
  return parseHash(value) !== null;
}

/** Compara en tiempo constante. Un hash malformado nunca coincide. */
export async function verifyPassword(password, storedHash) {
  const parsed = parseHash(storedHash);
  if (typeof password !== 'string' || parsed === null) return false;
  const key = await deriveKey(password, parsed.salt, parsed);
  return key.length === parsed.expected.length && timingSafeEqual(key, parsed.expected);
}

function deriveKey(password, salt, { cost, blockSize, parallelism, keyBytes }) {
  return scryptAsync(password, salt, keyBytes, {
    N: cost, r: blockSize, p: parallelism, maxmem: MEMORY_LIMIT_FACTOR * cost * blockSize,
  });
}

function parseHash(value) {
  if (typeof value !== 'string') return null;
  const [prefix, cost, blockSize, parallelism, salt, hash, ...extra] = value.split(HASH_SEPARATOR);
  if (prefix !== HASH_PREFIX || extra.length > 0 || !salt || !hash) return null;
  if (!HEX_PATTERN.test(salt) || !HEX_PATTERN.test(hash) || salt.length % 2 || hash.length % 2) return null;
  const numbers = [cost, blockSize, parallelism].map(Number);
  if (!numbers.every((n) => Number.isInteger(n) && n > 0)) return null;
  const [N, r, p] = numbers;
  if ((N & (N - 1)) !== 0) return null; // scrypt exige una potencia de 2
  return {
    cost: N, blockSize: r, parallelism: p,
    salt: Buffer.from(salt, 'hex'), expected: Buffer.from(hash, 'hex'), keyBytes: hash.length / 2,
  };
}
