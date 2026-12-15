import pg from 'pg';

const POOL_SIZE = 4;
const LOCK_RETRY_MS = 1000;

/**
 * Conexión a PostgreSQL con la interfaz mínima que usa PostgresStore:
 *   query(text, params) · transaction(fn(tx)) · acquireLock(key, { timeoutMs }) · close()
 * Las pruebas usan otro adaptador con la misma interfaz (PGlite, un PostgreSQL real en proceso).
 */
export function createPostgresDatabase(connectionString) {
  if (typeof connectionString !== 'string' || connectionString.length === 0) {
    throw new Error('Falta DATABASE_URL para conectar con PostgreSQL');
  }
  const pool = new pg.Pool({ connectionString, max: POOL_SIZE });
  // Un error en una conexión ociosa no debe tumbar el proceso: se registra y el pool la descarta.
  pool.on('error', (error) => console.error('Error en una conexión ociosa de PostgreSQL:', error));
  let lockClient = null;

  return {
    query: (text, params) => pool.query(text, params),

    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('No se pudo revertir la transacción:', rollbackError);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    /**
     * Toma un cerrojo de aplicación que dura mientras viva el proceso (se libera al cerrar la conexión).
     * Garantiza que una sola instancia escriba a la vez; una segunda espera a que la primera termine.
     */
    async acquireLock(key, { timeoutMs }) {
      const client = await pool.connect();
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [key]);
        if (rows[0].locked) {
          lockClient = client;
          return;
        }
        if (Date.now() >= deadline) {
          client.release();
          throw new Error('Otra instancia de AutoCore está usando la base de datos; no se pudo obtener el cerrojo a tiempo');
        }
        await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
      }
    },

    async close() {
      if (lockClient) {
        lockClient.release(true); // destruye la conexión: PostgreSQL libera el cerrojo
        lockClient = null;
      }
      await pool.end();
    },
  };
}
