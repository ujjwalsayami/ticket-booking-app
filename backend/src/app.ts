import express from 'express';
import type { Pool } from 'pg';
import { pool as defaultPool } from './db/pool';
import { errorHandler, notFound } from './middleware/errors';
import { bookingsRouter } from './routes/bookings';
import { catalogRouter } from './routes/catalog';

export function createApp(pool: Pool = defaultPool) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  // Liveness + DB reachability; a load balancer would use this to eject unhealthy instances.
  app.get('/healthz', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.use('/api', catalogRouter(pool));
  app.use('/api/bookings', bookingsRouter(pool));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
