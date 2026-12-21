import { readFileSync } from 'fs';
import { join } from 'path';
import type { Pool } from 'pg';
import { pool } from './pool';

// Arbitrary constant key for a Postgres advisory lock so concurrent starts
// (e.g. several backend replicas booting together) do not race on CREATE TABLE.
const MIGRATION_LOCK_KEY = 727001;

export async function migrate(p: Pool = pool): Promise<void> {
  const sql = readFileSync(join(__dirname, 'schema.sql'), 'utf8');
  const client = await p.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query(sql);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
    client.release();
  }
}

if (require.main === module) {
  migrate()
    .then(() => console.log('migrated'))
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => pool.end());
}
