/**
 * MCP over stdio, for local agents (Claude Code, Claude Desktop, …):
 *   node dist/cli/mcp-stdio.js        (after npm run build)
 *   npx tsx src/cli/mcp-stdio.ts      (from source)
 *
 * The agent starts this process and talks to it over stdin/stdout, so:
 *   - stdout carries only MCP messages; logs go to stderr. Don't launch it through `npm run`
 *     without --silent: npm prints a banner on stdout, which breaks the protocol.
 *   - No bearer key: only the local process that started it can talk to it. API_KEY is not
 *     required here.
 *   - It runs its own scan worker (unless WORKER_ENABLED=false), so scans finish even when no
 *     HTTP server is running. With PGlite, never point it at a data directory another process
 *     (such as `npm run dev`) has open; use its own directory or a shared Postgres (D60).
 *
 * The working directory is set to the repository root first, so `.env` and a relative PGlite
 * path resolve the same way wherever the agent launches the command from.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { fileURLToPath } from 'node:url';
import { loadDotEnvIfPresent } from '../config/dotenv.js';
import { loadEnv } from '../config/env.js';
import { createAppContext } from '../context.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createLogger } from '../logger.js';
import { createMcpServer } from '../mcp/server.js';
import { createAppWorker } from '../scans/job.js';

// src/cli/ and dist/cli/ are both two levels below the repository root.
process.chdir(fileURLToPath(new URL('../../', import.meta.url)));
loadDotEnvIfPresent();

// The key guards HTTP only; stdio has no network surface. A placeholder satisfies validation.
const env = loadEnv({
  ...process.env,
  API_KEY: process.env.API_KEY || 'stdio-transport-has-no-api-key',
});
const logger = createLogger(env.LOG_LEVEL, 'stderr');
const handle = createDb(env.DATABASE_URL);
if (env.MIGRATE_ON_START) {
  await runMigrations(handle);
  logger.info('migrations applied');
}

const ctx = createAppContext({ env, db: handle.db, logger });
const server = createMcpServer(ctx);
const worker = env.WORKER_ENABLED ? createAppWorker(ctx) : null;
worker?.start();
await server.connect(new StdioServerTransport());
logger.info({ worker: Boolean(worker) }, 'MCP stdio server ready');

let closing = false;
async function shutdown(reason: string): Promise<void> {
  if (closing) return;
  closing = true;
  logger.info({ reason }, 'MCP stdio server stopping');
  // Let the current scan job finish its in-flight calls; an unfinished scan resumes next start.
  await worker?.stop();
  await server.close();
  await handle.close();
  process.exit(0);
}
// The agent closing our stdin is the normal way a stdio server is told to stop.
process.stdin.on('end', () => void shutdown('stdin closed'));
process.stdin.on('close', () => void shutdown('stdin closed'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
