/**
 * Builds an isolated app for tests: fresh database, migrations applied, silent logger, mock
 * engine and mock extractor, and a worker that is not started (tests call drain()/runOnce()).
 *
 * Uses in-memory PGlite by default. Set TEST_DATABASE_URL=postgres://… to run the same tests
 * against a real Postgres (e.g. the docker compose database); that database should be empty.
 */
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/api/server.js';
import { loadEnv } from '../../src/config/env.js';
import { createAppContext, type AppContext } from '../../src/context.js';
import { createDb, type DbHandle } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { HttpDeps } from '../../src/engines/http.js';
import { createLogger } from '../../src/logger.js';
import type { Worker } from '../../src/queue/worker.js';
import { createAppWorker } from '../../src/scans/job.js';

export const TEST_API_KEY = 'test-api-key-0123456789';

export interface TestApp {
  ctx: AppContext;
  app: FastifyInstance;
  handle: DbHandle;
  worker: Worker;
  authHeader: { authorization: string };
  close(): Promise<void>;
}

export async function createTestApp(
  overrides: Record<string, string> = {},
  options: { httpDeps?: HttpDeps } = {},
): Promise<TestApp> {
  const env = loadEnv({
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
  const ctx = createAppContext({
    env,
    db: handle.db,
    logger: createLogger(env.LOG_LEVEL),
    httpDeps: options.httpDeps,
  });
  const app = await buildServer(ctx);
  await app.ready();
  const worker = createAppWorker(ctx);
  return {
    ctx,
    app,
    handle,
    worker,
    authHeader: { authorization: `Bearer ${TEST_API_KEY}` },
    async close() {
      await worker.stop();
      await app.close();
      await handle.close();
    },
  };
}
