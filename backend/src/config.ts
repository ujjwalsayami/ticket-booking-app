// Central place for environment-driven configuration.
export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl:
    process.env.DATABASE_URL ?? 'postgres://ticketing:ticketing@localhost:5432/ticketing',
  // NODE_ENV gates the X-Simulate-Payment header (see paymentSimulator). docker-compose
  // sets it explicitly to "development"; production deployments MUST set "production".
  nodeEnv: process.env.NODE_ENV ?? 'development',
  poolMax: Number(process.env.PG_POOL_MAX ?? 20),
  // Booking limits and timeouts (see bookingService for why each exists).
  maxTicketsPerOrder: Number(process.env.MAX_TICKETS_PER_ORDER ?? 10),
  lockTimeoutMs: Number(process.env.LOCK_TIMEOUT_MS ?? 2000),
  statementTimeoutMs: Number(process.env.STATEMENT_TIMEOUT_MS ?? 5000),
  paymentTimeoutMs: Number(process.env.PAYMENT_TIMEOUT_MS ?? 3000),
  paymentFailureRate: Number(process.env.PAYMENT_FAILURE_RATE ?? 0),
};
