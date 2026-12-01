/**
 * Builds the answer engines from configuration.
 *
 * An engine is available when it is listed in ENGINES and (for real providers) its API key is
 * set and its model has a price in the pricing file. Anything else makes that engine
 * unavailable with a reason, never a startup error. Each real engine is wrapped in its own
 * concurrency limit, shared by every scan in this process.
 *
 * Adding a provider: see docs/extending.md ("Add an answer engine").
 */
import pLimit from 'p-limit';
import { ENGINE_IDS, type Env, type EngineId } from '../config/env.js';
import type { Logger } from '../logger.js';
import type { AdapterConfig } from './adapter.js';
import { createGeminiEngine } from './gemini/index.js';
import type { HttpDeps } from './http.js';
import { createMockEngine, MOCK_MODEL, type MockConfig } from './mock/index.js';
import { createOpenAIEngine } from './openai/index.js';
import { createPerplexityEngine } from './perplexity/index.js';
import type { PricingFile } from './pricing.js';
import type { AnswerEngine, ScanContext } from './types.js';

export interface UnavailableEngine {
  id: EngineId;
  reason: string;
}

/** One known engine as list_engines reports it: available or not, and why. */
export interface EngineInfo {
  id: EngineId;
  available: boolean;
  /** True for the mock engine: its answers are made up, for testing only. */
  isMock: boolean;
  /** Model it uses (or would use once enabled). */
  model: string;
  /** Why it is unavailable; null when available. */
  reason: string | null;
}

export const NOT_ENABLED_REASON = 'not enabled on this server (ENGINES setting)';

export interface EngineRegistry {
  /** Engines that can be used, in ENGINES order. */
  readonly availableIds: EngineId[];
  /** Engines listed in ENGINES that cannot be used, with the reason. */
  readonly unavailable: UnavailableEngine[];
  /** Every engine the code knows (openai, gemini, perplexity, mock), available or not. */
  readonly catalog: EngineInfo[];
  /**
   * The engines to use for one scan. The mock gets the scan's context (brand, competitors,
   * sequence); real adapters are shared instances and never see it.
   */
  forScan(ids: EngineId[], context?: ScanContext): AnswerEngine[];
}

type RealEngineId = Exclude<EngineId, 'mock'>;

const REAL_ENGINES: Record<
  RealEngineId,
  {
    create: (c: AdapterConfig, env: Env) => AnswerEngine;
    key: (env: Env) => string | undefined;
    model: (env: Env) => string | undefined;
    concurrency: (env: Env) => number;
  }
> = {
  openai: {
    create: (c, env) => createOpenAIEngine({ ...c, searchMode: env.OPENAI_SEARCH_MODE }),
    key: (e) => e.OPENAI_API_KEY,
    model: (e) => e.OPENAI_MODEL,
    concurrency: (e) => e.OPENAI_CONCURRENCY,
  },
  gemini: {
    create: createGeminiEngine,
    key: (e) => e.GEMINI_API_KEY,
    model: (e) => e.GEMINI_MODEL,
    concurrency: (e) => e.GEMINI_CONCURRENCY,
  },
  perplexity: {
    create: createPerplexityEngine,
    key: (e) => e.PERPLEXITY_API_KEY,
    model: (e) => e.PERPLEXITY_MODEL,
    concurrency: (e) => e.PERPLEXITY_CONCURRENCY,
  },
};

export interface RegistryDeps {
  env: Env;
  pricing: PricingFile;
  logger?: Logger | undefined;
  httpDeps?: HttpDeps | undefined;
}

export function createEngineRegistry({
  env,
  pricing,
  logger,
  httpDeps,
}: RegistryDeps): EngineRegistry {
  const real = new Map<EngineId, AnswerEngine>();
  const unavailable: UnavailableEngine[] = [];
  const mockConfig: MockConfig = {
    drift: env.MOCK_DRIFT,
    costPerCallUsd: env.MOCK_COST_PER_CALL_USD,
    failureRate: env.MOCK_FAILURE_RATE,
  };

  for (const id of env.ENGINES) {
    if (id === 'mock') continue;
    const def = REAL_ENGINES[id];
    const apiKey = def.key(env);
    if (!apiKey) {
      unavailable.push({ id, reason: `no API key set (${id.toUpperCase()}_API_KEY)` });
      continue;
    }
    const enginePricing = pricing.engines[id];
    const model = def.model(env) ?? enginePricing.defaultModel;
    try {
      const engine = def.create(
        {
          apiKey,
          model,
          pricing: enginePricing,
          timeoutMs: env.ENGINE_TIMEOUT_MS,
          maxRetries: env.ENGINE_MAX_RETRIES,
          logger,
          httpDeps,
        },
        env,
      );
      real.set(id, withConcurrencyLimit(engine, def.concurrency(env)));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger?.error({ engine: id, reason }, 'answer engine unavailable');
      unavailable.push({ id, reason });
    }
  }

  const availableIds = env.ENGINES.filter((id) => id === 'mock' || real.has(id));
  if (unavailable.length > 0) logger?.info({ unavailable }, 'some answer engines are unavailable');

  const catalog: EngineInfo[] = ENGINE_IDS.map((id) => {
    const isMock = id === 'mock';
    const model = isMock
      ? MOCK_MODEL
      : (real.get(id)?.model ?? REAL_ENGINES[id].model(env) ?? pricing.engines[id].defaultModel);
    const available = availableIds.includes(id);
    const reason = available
      ? null
      : (unavailable.find((u) => u.id === id)?.reason ??
        (isMock ? `${NOT_ENABLED_REASON}; the mock engine is for testing` : NOT_ENABLED_REASON));
    return { id, available, isMock, model, reason };
  });

  return {
    availableIds,
    unavailable,
    catalog,
    forScan(ids, context) {
      return ids.map((id) => {
        if (!availableIds.includes(id)) throw new Error(`Engine "${id}" is not available`);
        return id === 'mock'
          ? createMockEngine(mockConfig, context)
          : (real.get(id) as AnswerEngine);
      });
    },
  };
}

/** Wraps `ask` so at most `concurrency` calls to this provider run at once. */
export function withConcurrencyLimit(engine: AnswerEngine, concurrency: number): AnswerEngine {
  const limit = pLimit(concurrency);
  return {
    id: engine.id,
    model: engine.model,
    concurrency,
    estimateCostUsd: (n) => engine.estimateCostUsd(n),
    ask: (question, opts) => limit(() => engine.ask(question, opts)),
  };
}
