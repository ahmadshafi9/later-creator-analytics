/**
 * A single pg Pool for the process. Everything DB-facing goes through here so
 * the connection string is configured in exactly one place.
 */

import { Pool, type QueryResultRow } from 'pg';

export const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://postgres:dev@localhost:5432/postgres';

export const pool = new Pool({ connectionString: DATABASE_URL });

export function query<T extends QueryResultRow>(text: string, params?: unknown[]) {
  return pool.query<T>(text, params);
}

export function closePool(): Promise<void> {
  return pool.end();
}
