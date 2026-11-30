/** `npm run migrate` (or `node dist/cli/migrate.js`): apply migrations and exit. */
import { loadDotEnvIfPresent } from '../config/dotenv.js';
import { loadEnv } from '../config/env.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';

loadDotEnvIfPresent();
const env = loadEnv();
const handle = createDb(env.DATABASE_URL);
try {
  await runMigrations(handle);
  console.log('Migrations applied.');
} finally {
  await handle.close();
}
