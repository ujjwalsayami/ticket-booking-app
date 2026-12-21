import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL } from './test/testDb';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/globalSetup.ts'],
    // All files share one Postgres database, so run them one after another.
    fileParallelism: false,
    testTimeout: 20_000,
    env: {
      // Separate database: tests truncate tables and must never touch dev data.
      DATABASE_URL: TEST_DATABASE_URL,
      // Pool >= the concurrent requests the tests fire, otherwise requests just queue (valid but slow).
      PG_POOL_MAX: '60',
      // Short timeouts so the in-flight / timeout cases are quick and deterministic:
      LOCK_TIMEOUT_MS: '300',      // < the slow-payment delay used below -> REQUEST_IN_PROGRESS
      PAYMENT_TIMEOUT_MS: '1500',  // simulated provider timeout
      PAYMENT_FAILURE_RATE: '0',
    },
  },
});
