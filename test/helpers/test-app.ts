/**
 * Builds an isolated app for tests: fresh database, migrations applied, silent logger.
 *
 * Uses in-memory PGlite by default. Set TEST_DATABASE_URL=postgres://… to run the same tests
 * against a real Postgres (e.g. the docker compose database); that database should be empty.
 */
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/api/server.js';
import { loadEnv, type Env } from '../../src/config/env.js';
import type { AppContext } from '../../src/context.js';
import { createDb, type DbHandle } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createLogger } from '../../src/logger.js';

export const TEST_API_KEY = 'test-api-key-0123456789';

export interface TestApp {
  ctx: AppContext;
  app: FastifyInstance;
  handle: DbHandle;
  authHeader: { authorization: string };
  close(): Promise<void>;
}

export async function createTestApp(overrides: Record<string, string> = {}): Promise<TestApp> {
  const env: Env = loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'pglite://memory',
    API_KEY: TEST_API_KEY,
    ENGINES: 'mock',
    EXTRACTOR_PROVIDER: 'mock',
    ...overrides,
  });
  const handle = createDb(env.DATABASE_URL);
  await runMigrations(handle);
  const ctx: AppContext = { env, db: handle.db, logger: createLogger(env.LOG_LEVEL) };
  const app = await buildServer(ctx);
  await app.ready();
  return {
    ctx,
    app,
    handle,
    authHeader: { authorization: `Bearer ${TEST_API_KEY}` },
    async close() {
      await app.close();
      await handle.close();
    },
  };
}
