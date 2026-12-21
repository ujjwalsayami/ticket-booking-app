import { createApp } from './app';
import { config } from './config';
import { pool } from './db/pool';
import { migrate } from './db/migrate';
import { seed } from './db/seed';

async function main() {
  // Both are idempotent and safe if several instances boot at once (advisory lock + ON CONFLICT).
  await migrate(pool);
  await seed(pool);
  const server = createApp().listen(config.port, () => console.log(`backend listening on :${config.port}`));
  const shutdown = () => server.close(() => pool.end().then(() => process.exit(0)));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => { console.error(e); process.exit(1); });
