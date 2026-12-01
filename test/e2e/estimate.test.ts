/**
 * The cost estimate with the real adapters configured (fake keys, no calls are made) and the
 * committed pricing file. Checks the breakdown shape and the D38 claim that a 50-question scan
 * on all three engines, extraction included, fits the default $15 cap.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngineRegistry } from '../../src/engines/registry.js';
import { createBrand } from '../../src/services/brands.js';
import { addQuestions } from '../../src/services/questions.js';
import { estimateScanCost, runScan } from '../../src/services/scans.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { stubHttp } from '../helpers/http-stub.js';

describe('estimate with real engine pricing', () => {
  let t: TestApp;
  let brandId: string;
  const http = stubHttp([]); // any HTTP call would fail the test

  beforeAll(async () => {
    t = await createTestApp(
      {
        ENGINES: 'openai,gemini,perplexity',
        OPENAI_API_KEY: 'sk-fake',
        GEMINI_API_KEY: 'g-fake',
        PERPLEXITY_API_KEY: 'p-fake',
        EXTRACTOR_PROVIDER: 'openai',
      },
      { httpDeps: http.deps },
    );
    const brand = await createBrand(t.ctx, { name: 'Vivid Ads', domains: ['vividads.com.au'] });
    brandId = brand.id;
    await addQuestions(
      t.ctx,
      brandId,
      Array.from({ length: 50 }, (_, i) => ({ text: `Signage question ${i + 1} in Australia?` })),
    );
  });
  afterAll(async () => {
    await t.close();
  });

  it('lists each engine and the extraction separately, and 50 questions fit the $15 cap', async () => {
    const e = await estimateScanCost(t.ctx, { brandId });
    expect(e.lines.map((l) => (l.kind === 'answers' ? l.engine : `extraction:${l.model}`))).toEqual(
      ['openai', 'gemini', 'perplexity', 'extraction:gpt-6-luna'],
    );
    const byKey = Object.fromEntries(
      e.lines.map((l) => [l.kind === 'answers' ? l.engine : 'extraction', l]),
    );
    expect(byKey.openai).toMatchObject({ model: 'gpt-6.2-astra', units: 50, unitCostUsd: 0.176 });
    expect(byKey.gemini).toMatchObject({ model: 'gemini-3.8-flash', units: 50 });
    expect(byKey.perplexity).toMatchObject({ model: 'perplexity/sonar', units: 50 });
    // 150 answers × (2500 × $0.10/M + 300 × $0.50/M) = 150 × $0.0004
    expect(byKey.extraction).toMatchObject({
      kind: 'extraction',
      provider: 'openai',
      units: 150,
      unitCostUsd: 0.0004,
      costUsd: 0.06,
    });
    const sum = e.lines.reduce((s, l) => s + l.costUsd, 0);
    expect(e.totalUsd).toBeCloseTo(sum, 6);
    expect(e.totalUsd).toBeGreaterThan(10);
    expect(e.totalUsd).toBeLessThanOrEqual(15);
    expect(e).toMatchObject({ withinCap: true, maxScanCostUsd: 15, questionCount: 50 });
    // Real engines only: not mock data. The one engine not running is listed with its reason.
    expect(e.isMock).toBe(false);
    expect(e.enginesNotRunning).toEqual([
      {
        id: 'mock',
        reason: 'not enabled on this server (ENGINES setting); the mock engine is for testing',
      },
    ]);
    expect(http.requests).toHaveLength(0);
  });

  it('can be narrowed to one engine, and lists the others as not running', async () => {
    const e = await estimateScanCost(t.ctx, { brandId, engines: ['perplexity'] });
    expect(e.lines).toHaveLength(2);
    expect(e.lines[1]).toMatchObject({ kind: 'extraction', units: 50 });
    expect(e.enginesNotRunning.map((x) => `${x.id}: ${x.reason}`)).toEqual([
      'openai: available, but not requested for this scan',
      'gemini: available, but not requested for this scan',
      'mock: not enabled on this server (ENGINES setting); the mock engine is for testing',
    ]);
  });

  it('lists engines without a key even when no engines were named', async () => {
    const original = t.ctx.engines;
    t.ctx.engines = createEngineRegistry({
      env: { ...t.ctx.env, ENGINES: ['openai', 'perplexity'], OPENAI_API_KEY: undefined },
      pricing: t.ctx.pricing,
      httpDeps: http.deps,
    });
    try {
      const e = await estimateScanCost(t.ctx, { brandId });
      expect(e.engines).toEqual(['perplexity']);
      expect(e.enginesNotRunning).toEqual([
        { id: 'openai', reason: 'no API key set (OPENAI_API_KEY)' },
        { id: 'gemini', reason: 'not enabled on this server (ENGINES setting)' },
        {
          id: 'mock',
          reason: 'not enabled on this server (ENGINES setting); the mock engine is for testing',
        },
      ]);
    } finally {
      t.ctx.engines = original;
    }
  });

  it('refuses before calling anything when the cap is lower', async () => {
    t.ctx.env.MAX_SCAN_COST_USD = 5;
    try {
      await expect(runScan(t.ctx, { brandId, triggeredBy: 'api' })).rejects.toMatchObject({
        code: 'cost_cap_exceeded',
      });
    } finally {
      t.ctx.env.MAX_SCAN_COST_USD = 15;
    }
    expect(http.requests).toHaveLength(0);
  });
});
