/**
 * Loads a brand setup file into the database: the brand, its competitors and its questions.
 *
 *   npm run seed:example                         examples/vivid-ads.json, from source
 *   npm run seed:example -- path/to/brand.json   another setup file
 *   node dist/cli/seed-example.js                built (e.g. docker compose exec app …)
 *
 * Safe to run again: an existing brand is reused, and competitors and questions already there
 * are skipped (src/seed/example.ts). Applies migrations first when MIGRATE_ON_START is true
 * (the default), so it works on a fresh database.
 *
 * PGlite is single-process: stop `npm run dev` before seeding the same PGlite directory, or seed
 * through the running server's API instead. With Postgres (docker compose) it can run anytime.
 */
import { fileURLToPath } from 'node:url';
import { loadDotEnvIfPresent } from '../config/dotenv.js';
import { loadEnv } from '../config/env.js';
import { createAppContext } from '../context.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { AppError } from '../errors.js';
import { createLogger } from '../logger.js';
import { readBrandSetup, seedBrandSetup } from '../seed/example.js';

// src/cli/ and dist/cli/ are both two levels below the repository root.
const DEFAULT_FILE = fileURLToPath(new URL('../../examples/vivid-ads.json', import.meta.url));

loadDotEnvIfPresent();
// The key guards HTTP only; this script never listens. A placeholder satisfies validation.
const env = loadEnv({
  ...process.env,
  API_KEY: process.env.API_KEY || 'seed-script-needs-no-api-key',
});
const file = process.argv[2] ?? DEFAULT_FILE;
// Keep the output readable: errors only, unless LOG_LEVEL asks for debug detail. (Engine and
// extractor warnings, such as a missing provider key, don't matter for seeding.)
const logger = createLogger(['debug', 'trace'].includes(env.LOG_LEVEL) ? env.LOG_LEVEL : 'error');

const handle = createDb(env.DATABASE_URL);
try {
  const setup = readBrandSetup(file);
  if (env.MIGRATE_ON_START) await runMigrations(handle);
  const ctx = createAppContext({ env, db: handle.db, logger });
  const r = await seedBrandSetup(ctx, setup);

  console.log(`Seeded from ${file}`);
  console.log(
    `  Brand:       "${r.brandName}" ${r.brandCreated ? 'created' : 'already existed (unchanged)'}`,
  );
  console.log(`  brandId:     ${r.brandId}`);
  console.log(
    `  Competitors: ${r.competitorsAdded.length} added` +
      (r.competitorsExisting.length ? `, ${r.competitorsExisting.length} already there` : ''),
  );
  console.log(
    `  Questions:   ${r.questionsAdded} added` +
      (r.questionsSkipped ? `, ${r.questionsSkipped} already active (skipped)` : ''),
  );
  console.log(
    '\nThe example competitors and questions are PLACEHOLDERS: replace them before the first real scan.',
  );
  console.log(`Next: estimate a scan with POST /v1/scans/estimate {"brandId":"${r.brandId}"}`);
  console.log('      or the MCP tool estimate_scan_cost. See docs/agents.md.');
} catch (err) {
  if (err instanceof AppError) {
    console.error(`Seed failed (${err.code}): ${err.message}`);
    const issues = (err.details as { issues?: string[] } | undefined)?.issues;
    for (const issue of issues ?? []) console.error(`  ${issue}`);
    if (err.details && !issues) console.error(`  ${JSON.stringify(err.details)}`);
  } else {
    console.error(`Seed failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exitCode = 1;
} finally {
  await handle.close();
}
