import { createPool } from '../src/db/pool';
import { migrate } from '../src/db/migrate';
import { TEST_DATABASE_URL } from './testDb';

export default async function setup() {
  const pool = createPool(TEST_DATABASE_URL, 2);
  await migrate(pool);
  await pool.end();
}
