import { Kysely, MysqlDialect, type Transaction } from 'kysely';
import { createPool, type Pool, type PoolOptions } from 'mysql2';
import { getConfig } from '../config.js';
import type { Database } from './types.js';

export type Db = Kysely<Database>;
export type Trx = Transaction<Database>;
/** Either the root connection or an open transaction. */
export type DbOrTrx = Kysely<Database> | Transaction<Database>;

/** Connection options shared by the app pool, migrations and bulk scripts. */
export function mysqlOptions(extra: Partial<PoolOptions> = {}): PoolOptions {
  return {
    uri: getConfig().databaseUrl,
    timezone: 'Z',
    dateStrings: ['DATE'],
    decimalNumbers: false,
    supportBigNumbers: true,
    bigNumberStrings: false,
    charset: 'utf8mb4',
    ...extra,
  };
}

let pool: Pool | undefined;
let instance: Kysely<Database> | undefined;

export function getPool(): Pool {
  if (!pool) {
    pool = createPool(mysqlOptions({ connectionLimit: getConfig().databasePoolSize, waitForConnections: true }));
    // Every session works in UTC so CURRENT_TIMESTAMP/NOW() agree with the app.
    pool.on('connection', (conn) => {
      conn.query("SET time_zone = '+00:00'");
    });
  }
  return pool;
}

export function getDb(): Kysely<Database> {
  instance ??= new Kysely<Database>({ dialect: new MysqlDialect({ pool: async () => getPool() }) });
  return instance;
}

export async function closeDb(): Promise<void> {
  if (instance) {
    await instance.destroy();
  } else if (pool) {
    await new Promise<void>((resolve) => pool!.end(() => resolve()));
  }
  instance = undefined;
  pool = undefined;
}

/** Runs fn in a transaction (READ COMMITTED would allow phantom totals; default REPEATABLE READ + row locks). */
export function withTransaction<T>(fn: (trx: Trx) => Promise<T>): Promise<T> {
  return getDb().transaction().execute(fn);
}
