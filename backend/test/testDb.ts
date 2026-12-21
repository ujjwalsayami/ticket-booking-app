// Single source for the test database URL. globalSetup runs in the main process BEFORE
// vitest's `test.env` is applied, so it must not rely on process.env.DATABASE_URL.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://ticketing:ticketing@localhost:5432/ticketing_test';
