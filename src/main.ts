/**
 * Process entry point: config → logger → database (+ migrations) → context → HTTP server and
 * scan worker in one process. The HTTP server also serves MCP at /mcp (src/mcp/http.ts).
 */
import { buildServer } from './api/server.js';
import { loadDotEnvIfPresent } from './config/dotenv.js';
import { loadEnv } from './config/env.js';
import { createAppContext } from './context.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { createLogger } from './logger.js';
import { createAppWorker } from './scans/job.js';

loadDotEnvIfPresent();
const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const handle = createDb(env.DATABASE_URL);

if (env.MIGRATE_ON_START) {
  await runMigrations(handle);
  logger.info('migrations applied');
}

const ctx = createAppContext({ env, db: handle.db, logger });
const app = await buildServer(ctx);
await app.listen({ host: env.HOST, port: env.PORT });

const worker = env.WORKER_ENABLED ? createAppWorker(ctx) : null;
worker?.start();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  // Stop taking jobs and let the current one finish; an unfinished scan resumes on restart.
  await worker?.stop();
  await app.close();
  await handle.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
