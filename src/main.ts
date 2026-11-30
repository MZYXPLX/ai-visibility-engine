/**
 * Process entry point: config → logger → database (+ migrations) → HTTP server.
 * Later steps add the scan worker and the MCP endpoint to this same process.
 */
import { buildServer } from './api/server.js';
import { loadDotEnvIfPresent } from './config/dotenv.js';
import { loadEnv } from './config/env.js';
import type { AppContext } from './context.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { createLogger } from './logger.js';

loadDotEnvIfPresent();
const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const handle = createDb(env.DATABASE_URL);

if (env.MIGRATE_ON_START) {
  await runMigrations(handle);
  logger.info('migrations applied');
}

const ctx: AppContext = { env, db: handle.db, logger };
const app = await buildServer(ctx);
await app.listen({ host: env.HOST, port: env.PORT });

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  await app.close();
  await handle.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
