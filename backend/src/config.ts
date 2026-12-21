// Central place for environment-driven configuration.
export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl:
    process.env.DATABASE_URL ?? 'postgres://ticketing:ticketing@localhost:5432/ticketing',
  // NODE_ENV gates the X-Simulate-Payment header (see paymentSimulator). docker-compose
  // sets it explicitly to "development"; production deployments MUST set "production".
  nodeEnv: process.env.NODE_ENV ?? 'development',
  poolMax: Number(process.env.PG_POOL_MAX ?? 20),
};
