// Runs once before the whole test run. Integration tests need a database: when DATABASE_URL is
// set (it is in the `tools` container) the schema is migrated first. Unit tests need nothing.
export default async function setup(): Promise<void> {
  if (!process.env.DATABASE_URL) return;
  const { runMigrations } = await import('../src/db/migrate.js');
  await runMigrations();
  const { closeDb } = await import('../src/db/db.js');
  await closeDb();
}
