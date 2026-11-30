/**
 * Database connection factory.
 *
 * DATABASE_URL picks the driver:
 *   postgres://… or postgresql://…   → node-postgres pool (production, docker compose)
 *   pglite://memory                  → in-process PGlite, in memory (tests)
 *   pglite://./data/pglite           → in-process PGlite persisted to a folder (local dev, no Docker)
 *
 * Both drivers expose the same Drizzle API, typed here as `Db`, so services never know which
 * one they are talking to.
 */
import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema.js';

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;

export interface DbHandle {
  db: Db;
  driver: 'postgres' | 'pglite';
  close(): Promise<void>;
}

const PGLITE_PREFIX = 'pglite://';

export function createDb(databaseUrl: string): DbHandle {
  if (databaseUrl.startsWith(PGLITE_PREFIX)) {
    const location = databaseUrl.slice(PGLITE_PREFIX.length);
    const inMemory = location === '' || location === 'memory';
    // PGlite does not create missing parent folders (e.g. ./data on a fresh clone).
    if (!inMemory) mkdirSync(location, { recursive: true });
    const client = inMemory ? new PGlite() : new PGlite(location);
    const db = drizzlePglite({ client, schema });
    return { db, driver: 'pglite', close: () => client.close() };
  }

  if (/^postgres(ql)?:\/\//.test(databaseUrl)) {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
    const db = drizzlePg({ client: pool, schema });
    return { db, driver: 'postgres', close: () => pool.end() };
  }

  throw new Error('DATABASE_URL must start with postgres://, postgresql:// or pglite://');
}
