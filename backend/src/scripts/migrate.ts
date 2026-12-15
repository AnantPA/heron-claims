import { runMigrations } from '../db/migrate.js';
import { ensureBucket } from '../lib/s3.js';

// One-shot container command: apply schema migrations and make sure the storage bucket exists.
async function main() {
  const applied = await runMigrations((msg) => console.log(msg));
  console.log(applied.length ? `Applied ${applied.length} migration(s).` : 'Database schema is up to date.');
  await ensureBucket();
  console.log('Storage bucket is ready.');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  },
);
