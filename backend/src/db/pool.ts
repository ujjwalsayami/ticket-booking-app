import { Pool } from 'pg';
import { config } from '../config';

export function createPool(connectionString = config.databaseUrl, max = config.poolMax): Pool {
  return new Pool({ connectionString, max });
}

export const pool = createPool();
