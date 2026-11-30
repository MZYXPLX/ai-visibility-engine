/**
 * Everything a request handler, MCP tool or worker needs, created once in main.ts (or in a test)
 * and passed down explicitly. No module-level singletons, so tests can build isolated instances.
 */
import type { Env } from './config/env.js';
import type { Db } from './db/client.js';
import type { Logger } from './logger.js';

export interface AppContext {
  env: Env;
  db: Db;
  logger: Logger;
}
