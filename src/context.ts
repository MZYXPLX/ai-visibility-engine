/**
 * Everything a request handler, MCP tool or worker needs, created once in main.ts (or in a test)
 * and passed down explicitly. No module-level singletons, so tests can build isolated instances.
 */
import type { Env } from './config/env.js';
import type { Db } from './db/client.js';
import type { HttpDeps } from './engines/http.js';
import { loadPricing, type PricingFile } from './engines/pricing.js';
import { createEngineRegistry, type EngineRegistry } from './engines/registry.js';
import { createExtractor, type Extractor } from './extraction/extract.js';
import { createJudge } from './extraction/llm/index.js';
import type { Logger } from './logger.js';
import { ScanEvents } from './scans/events.js';

export interface AppContext {
  env: Env;
  db: Db;
  logger: Logger;
  /** Prices, default models and estimate assumptions (config/pricing.json). */
  pricing: PricingFile;
  /** Answer engines available with the current configuration. */
  engines: EngineRegistry;
  /** Deterministic detection + optional LLM judge. */
  extractor: Extractor;
  /** In-process events (e.g. scan.finished): the seam for webhooks later. */
  events: ScanEvents;
}

export interface ContextDeps {
  env: Env;
  db: Db;
  logger: Logger;
  /** Defaults to PRICING_FILE or config/pricing.json. */
  pricing?: PricingFile | undefined;
  /** Injected in tests to stub provider HTTP. */
  httpDeps?: HttpDeps | undefined;
}

export function createAppContext({ env, db, logger, pricing, httpDeps }: ContextDeps): AppContext {
  const prices = pricing ?? loadPricing(env.PRICING_FILE);
  const engines = createEngineRegistry({ env, pricing: prices, logger, httpDeps });
  const { judge, reason } = createJudge({ env, pricing: prices, logger, httpDeps });
  logger.info(
    {
      engines: engines.availableIds,
      unavailable: engines.unavailable,
      extractor: judge ? `${judge.provider}:${judge.model}` : 'deterministic',
      extractorNote: reason,
    },
    'engines configured',
  );
  return {
    env,
    db,
    logger,
    pricing: prices,
    engines,
    extractor: createExtractor({ judge, logger }),
    events: new ScanEvents(),
  };
}
