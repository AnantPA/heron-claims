import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnection } from 'mysql2/promise';
import { mysqlOptions } from './db.js';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/**
 * Applies every migrations/*.sql file not yet recorded in schema_migrations, in file-name order.
 * A MySQL named lock makes concurrent runs (several containers starting at once) safe.
 */
export async function runMigrations(log: (msg: string) => void = () => {}): Promise<string[]> {
  const conn = await createConnection({ ...mysqlOptions(), multipleStatements: true });
  const applied: string[] = [];
  try {
    await conn.query("SET time_zone = '+00:00'");
    const [lockRows] = await conn.query<any[]>("SELECT GET_LOCK('heron_migrations', 60) AS got");
    if (lockRows[0]?.got !== 1) throw new Error('Could not acquire the migration lock within 60 seconds');
    try {
      await conn.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           name VARCHAR(200) NOT NULL PRIMARY KEY,
           applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
         ) ENGINE=InnoDB`,
      );
      const [doneRows] = await conn.query<any[]>('SELECT name FROM schema_migrations');
      const done = new Set(doneRows.map((r) => r.name as string));
      const files = readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();
      for (const file of files) {
        if (done.has(file)) continue;
        log(`Applying migration ${file}`);
        await conn.query(readFileSync(join(migrationsDir, file), 'utf8'));
        await conn.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
        applied.push(file);
      }
    } finally {
      await conn.query("SELECT RELEASE_LOCK('heron_migrations')");
    }
  } finally {
    await conn.end();
  }
  return applied;
}
