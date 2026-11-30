/**
 * Builds the judge from configuration (EXTRACTOR_PROVIDER, EXTRACTOR_MODEL). Like the answer
 * engines, a missing key or an unpriced model is not a startup error: extraction then runs
 * deterministic-only and the reason is logged once.
 */
import pLimit from 'p-limit';
import type { Env } from '../../config/env.js';
import type { HttpDeps } from '../../engines/http.js';
import type { PricingFile } from '../../engines/pricing.js';
import type { Logger } from '../../logger.js';
import { createGeminiJudge } from './gemini.js';
import { createMockJudge } from './mock.js';
import { createOpenAIJudge } from './openai.js';
import type { Judge } from './types.js';

export interface JudgeDeps {
  env: Env;
  pricing: PricingFile;
  logger?: Logger | undefined;
  httpDeps?: HttpDeps | undefined;
}

export interface JudgeSetup {
  judge: Judge | null;
  /** Why there is no judge, when there is none. */
  reason?: string;
}

export function createJudge({ env, pricing, logger, httpDeps }: JudgeDeps): JudgeSetup {
  const provider = env.EXTRACTOR_PROVIDER;
  if (provider === 'none') return { judge: null, reason: 'EXTRACTOR_PROVIDER=none' };
  if (provider === 'mock') return { judge: createMockJudge() };

  const apiKey = provider === 'openai' ? env.OPENAI_API_KEY : env.GEMINI_API_KEY;
  if (!apiKey) {
    const reason = `${provider.toUpperCase()}_API_KEY is not set`;
    logger?.warn(
      { provider, reason },
      'LLM extractor unavailable; extraction is deterministic only',
    );
    return { judge: null, reason };
  }
  const config = {
    apiKey,
    model: env.EXTRACTOR_MODEL ?? pricing.extraction.defaultModels[provider],
    pricing,
    timeoutMs: env.ENGINE_TIMEOUT_MS,
    maxRetries: env.ENGINE_MAX_RETRIES,
    logger,
    httpDeps,
  };
  try {
    const judge =
      provider === 'openai'
        ? createOpenAIJudge({ ...config, reasoningEffort: env.EXTRACTOR_REASONING_EFFORT })
        : createGeminiJudge(config);
    const concurrency = provider === 'openai' ? env.OPENAI_CONCURRENCY : env.GEMINI_CONCURRENCY;
    return { judge: withJudgeConcurrency(judge, concurrency) };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger?.warn(
      { provider, reason },
      'LLM extractor unavailable; extraction is deterministic only',
    );
    return { judge: null, reason };
  }
}

/** At most `concurrency` judge calls at once (separate from the answer-engine limit). */
export function withJudgeConcurrency(judge: Judge, concurrency: number): Judge {
  const limit = pLimit(concurrency);
  return {
    provider: judge.provider,
    model: judge.model,
    estimateCostUsd: (n) => judge.estimateCostUsd(n),
    judge: (input) => limit(() => judge.judge(input)),
  };
}
