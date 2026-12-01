import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';
import { createEngineRegistry, withConcurrencyLimit } from '../../src/engines/registry.js';
import type { AnswerEngine, RawAnswer } from '../../src/engines/types.js';
import { testPricing } from '../helpers/fixtures.js';

const base = { DATABASE_URL: 'pglite://memory', API_KEY: 'a-long-enough-api-key' };
const pricing = testPricing();

describe('engine registry', () => {
  it('marks engines without a key as unavailable, not an error', () => {
    const reg = createEngineRegistry({
      env: loadEnv({ ...base, ENGINES: 'openai,gemini,perplexity' }),
      pricing,
    });
    expect(reg.availableIds).toEqual([]);
    expect(reg.unavailable.map((u) => u.id)).toEqual(['openai', 'gemini', 'perplexity']);
    expect(reg.unavailable[0]?.reason).toBe('no API key set (OPENAI_API_KEY)');
  });

  it('makes keyed engines available with the default model from the pricing file', () => {
    const reg = createEngineRegistry({
      env: loadEnv({
        ...base,
        ENGINES: 'openai,gemini,mock',
        OPENAI_API_KEY: 'sk-x',
        GEMINI_API_KEY: 'g-x',
      }),
      pricing,
    });
    expect(reg.availableIds).toEqual(['openai', 'gemini', 'mock']);
    const [openai, gemini] = reg.forScan(['openai', 'gemini']);
    expect(openai?.model).toBe(pricing.engines.openai.defaultModel);
    expect(gemini?.model).toBe(pricing.engines.gemini.defaultModel);
  });

  it('honours model overrides and rejects unpriced models with a reason', () => {
    const reg = createEngineRegistry({
      env: loadEnv({
        ...base,
        ENGINES: 'openai,perplexity',
        OPENAI_API_KEY: 'sk-x',
        OPENAI_MODEL: 'gpt-6.2-sol',
        PERPLEXITY_API_KEY: 'p-x',
        PERPLEXITY_MODEL: 'perplexity/not-a-model',
      }),
      pricing,
    });
    expect(reg.availableIds).toEqual(['openai']);
    expect(reg.forScan(['openai'])[0]?.model).toBe('gpt-6.2-sol');
    expect(reg.unavailable[0]?.reason).toMatch(/no price for model "perplexity\/not-a-model"/);
  });

  it('refuses to hand out an unavailable engine', () => {
    const reg = createEngineRegistry({ env: loadEnv({ ...base, ENGINES: 'mock' }), pricing });
    expect(() => reg.forScan(['openai'])).toThrow(/not available/);
  });
});

describe('withConcurrencyLimit', () => {
  it('never runs more than the limit at once', async () => {
    let running = 0;
    let peak = 0;
    const slow: AnswerEngine = {
      id: 'mock',
      model: 'm',
      estimateCostUsd: () => 0,
      ask: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running -= 1;
        return {
          text: 't',
          citations: [],
          model: 'm',
          searched: true,
          costUsd: 0,
          rawResponse: null,
        } satisfies RawAnswer;
      },
    };
    const limited = withConcurrencyLimit(slow, 2);
    await Promise.all(
      Array.from({ length: 8 }, () => limited.ask('q', { country: 'AU', language: 'en' })),
    );
    expect(peak).toBe(2);
  });
});
