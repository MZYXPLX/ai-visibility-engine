/**
 * Live smoke test: asks ONE question with each configured answer engine and prints PASS / FAIL.
 * This spends real money (a few cents per engine). It is never part of `npm test`.
 *
 *   npm run smoke                       (from source)
 *   node dist/cli/smoke.js              (built, e.g. inside the Docker image)
 *
 * Optional env: SMOKE_QUESTION (default below), SMOKE_COUNTRY (default AU), plus the normal
 * provider keys, model overrides and ENGINES from .env.
 */
import { loadDotEnvIfPresent } from '../config/dotenv.js';
import { loadEnv } from '../config/env.js';
import { loadPricing } from '../engines/pricing.js';
import { createEngineRegistry } from '../engines/registry.js';
import type { AnswerEngine } from '../engines/types.js';
import { createLogger } from '../logger.js';

const DEFAULT_QUESTION = 'Where can I get custom printed signage made in Australia?';

loadDotEnvIfPresent();
const env = loadEnv();
const question = process.env.SMOKE_QUESTION?.trim() || DEFAULT_QUESTION;
const country = process.env.SMOKE_COUNTRY?.trim() || 'AU';
const registry = createEngineRegistry({
  env,
  pricing: loadPricing(env.PRICING_FILE),
  logger: createLogger(env.LOG_LEVEL === 'info' ? 'warn' : env.LOG_LEVEL),
});

console.log(`Smoke test: "${question}" (country ${country})\n`);
for (const u of registry.unavailable) console.log(`SKIP  ${u.id.padEnd(10)} ${u.reason}`);

const engines = registry.forScan(registry.availableIds);
if (engines.length === 0) {
  console.log('\nNo engines available. Set provider API keys (and ENGINES) in .env.');
  process.exit(1);
}

let failures = 0;
for (const engine of engines) {
  failures += (await runOne(engine)) ? 0 : 1;
}
console.log(`\n${engines.length - failures} passed, ${failures} failed.`);
process.exit(failures > 0 ? 1 : 0);

async function runOne(engine: AnswerEngine): Promise<boolean> {
  const started = Date.now();
  try {
    const answer = await engine.ask(question, { country, language: 'en' });
    const ms = Date.now() - started;
    const problems: string[] = [];
    if (answer.citations.length === 0) problems.push('no citations (web search may not have run)');
    const status = problems.length === 0 ? 'PASS' : 'WARN';
    console.log(
      `${status}  ${engine.id.padEnd(10)} model=${answer.model} ${ms}ms ` +
        `chars=${answer.text.length} citations=${answer.citations.length} ` +
        `queries=${answer.searchQueries?.length ?? 0} cost=$${answer.costUsd.toFixed(4)}`,
    );
    for (const p of problems) console.log(`      ${p}`);
    console.log(`      first citation: ${answer.citations[0]?.url ?? '-'}`);
    console.log(`      answer: ${answer.text.slice(0, 160).replace(/\s+/g, ' ')}…`);
    return true;
  } catch (err) {
    console.log(
      `FAIL  ${engine.id.padEnd(10)} ${err instanceof Error ? err.message : String(err)}`,
    );
    console.log(`      see docs/handover.md "If an adapter fails" for where to look.`);
    return false;
  }
}
