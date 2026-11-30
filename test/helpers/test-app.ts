/**
 * Builds an isolated app for tests: fresh database, migrations applied, silent logger, mock
 * engine and mock extractor, and a worker that is not started (tests call drain()/runOnce()).
 *
 * Uses in-memory PGlite by default. Set TEST_DATABASE_URL=postgres://… to run the same tests
 * against a real Postgres (e.g. the docker compose database). Each test app then gets its own
 * throwaway database (created from that URL, dropped on close), so test files can run in
 * parallel and never see each other's rows, exactly as with PGlite (D62). The URL's user needs
 * permission to create databases; the compose user has it.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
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
  const scratch = process.env.TEST_DATABASE_URL
    ? await createScratchDatabase(process.env.TEST_DATABASE_URL)
    : null;
  const env = loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: scratch?.url ?? 'pglite://memory',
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
      await scratch?.drop();
    },
  };
}

/** Creates an empty Postgres database next to the one in `baseUrl`, for one test app. */
async function createScratchDatabase(
  baseUrl: string,
): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `ave_test_${randomUUID().replace(/-/g, '')}`;
  const admin = async (sql: string) => {
    const client = new pg.Client({ connectionString: baseUrl });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };
  await admin(`CREATE DATABASE "${name}"`);
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    // FORCE (Postgres 13+) ends any connection a failed test left open.
    drop: () => admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
  };
}
