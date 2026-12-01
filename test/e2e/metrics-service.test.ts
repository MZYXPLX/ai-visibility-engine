/**
 * Metrics service on a real database (PGlite, or TEST_DATABASE_URL): scan selection, filters,
 * newest-extraction-wins, and change vs the previous finished scan. Rows are inserted directly;
 * the scan runner that normally writes them arrives in step 4.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineId } from '../../src/config/env.js';
import {
  answers,
  brands,
  competitors,
  extractions,
  questions,
  scans,
  type CompetitorMention,
} from '../../src/db/schema.js';
import { getMetrics } from '../../src/services/metrics.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('metrics service', () => {
  let t: TestApp;
  let brandId: string;
  let compId: string;
  let qPrice: string;
  let qQuality: string;
  const scanIds: string[] = [];

  async function addAnswer(
    scanId: string,
    questionId: string,
    engine: EngineId,
    facts: { mentioned: boolean; position?: number; cited?: boolean; comp?: boolean } | 'error',
  ) {
    const [a] = await t.ctx.db
      .insert(answers)
      .values({
        scanId,
        questionId,
        engine,
        model: 'mock-1',
        rawText: facts === 'error' ? null : 'text',
        searched: facts !== 'error',
        error: facts === 'error' ? 'simulated failure' : null,
      })
      .returning();
    if (!a || facts === 'error') return a;
    const comps: CompetitorMention[] = facts.comp ? [{ competitorId: compId, position: 1 }] : [];
    await t.ctx.db.insert(extractions).values({
      answerId: a.id,
      brandMentioned: facts.mentioned,
      brandPosition: facts.position ?? null,
      brandCited: facts.cited ?? false,
      sentiment: facts.mentioned ? 'positive' : 'not_mentioned',
      competitorsMentioned: comps,
      citedDomains: facts.cited ? ['vividads.com.au'] : ['reviews.example'],
      extractorVersion: '1+mock',
    });
    return a;
  }

  beforeAll(async () => {
    t = await createTestApp();
    const db = t.ctx.db;
    const [b] = await db
      .insert(brands)
      .values({ name: 'Vivid Ads', domains: ['vividads.com.au'] })
      .returning();
    brandId = b!.id;
    const [c] = await db
      .insert(competitors)
      .values({ brandId, name: 'Competitor One', domains: ['competitor-one.example'] })
      .returning();
    compId = c!.id;
    const qs = await db
      .insert(questions)
      .values([
        { brandId, text: 'Cheapest banner printing in Melbourne?', category: 'price' },
        { brandId, text: 'Best quality signage printer in Australia?', category: 'quality' },
      ])
      .returning();
    qPrice = qs[0]!.id;
    qQuality = qs[1]!.id;

    const base = {
      brandId,
      engines: ['mock'] as EngineId[],
      questionIds: [qPrice, qQuality],
      questionCount: 2,
      estimatedCostUsd: 0,
      triggeredBy: 'api' as const,
    };
    const inserted = await db
      .insert(scans)
      .values([
        { ...base, seq: 1, status: 'completed' },
        { ...base, seq: 2, status: 'partial', engines: ['mock', 'openai'] },
        { ...base, seq: 3, status: 'running' },
      ])
      .returning();
    scanIds.push(...inserted.map((s) => s.id));
    const [s1, s2, s3] = scanIds as [string, string, string];

    // Scan 1: brand in 1 of 2 answers.
    await addAnswer(s1, qPrice, 'mock', { mentioned: false, comp: true });
    await addAnswer(s1, qQuality, 'mock', { mentioned: true, position: 2, comp: true });
    // Scan 2: brand in both mock answers; the openai call failed.
    const first = await addAnswer(s2, qPrice, 'mock', {
      mentioned: true,
      position: 1,
      cited: true,
    });
    await addAnswer(s2, qQuality, 'mock', { mentioned: true, position: 1 });
    await addAnswer(s2, qPrice, 'openai', 'error');
    // A newer extraction of scan 2's first answer (e.g. re-run with a better extractor) wins.
    await db.insert(extractions).values({
      answerId: first!.id,
      brandMentioned: true,
      brandPosition: 2,
      brandCited: true,
      sentiment: 'neutral',
      competitorsMentioned: [{ competitorId: compId, position: 1 }],
      citedDomains: ['vividads.com.au'],
      extractorVersion: '2+mock',
      createdAt: new Date(Date.now() + 60_000),
    });
    // Scan 3 is still running.
    await addAnswer(s3, qPrice, 'mock', { mentioned: false });
  });

  afterAll(async () => {
    await t.close();
  });

  it('returns the latest finished scan by default, with change vs the previous one', async () => {
    const result = await getMetrics(t.ctx.db, { brandId });
    expect(result.scans).toHaveLength(1);
    const latest = result.scans[0]!;
    expect(latest).toMatchObject({ seq: 2, status: 'partial' });
    expect(latest.metrics.answers).toMatchObject({ total: 3, analysed: 2, errored: 1 });
    expect(latest.metrics.mentionRate).toBe(1);
    expect(latest.metrics.averagePosition).toBe(1.5); // newest extraction (position 2) + 1
    expect(latest.metrics.citationRate).toBe(0.5);
    expect(latest.metrics.sentiment).toMatchObject({ positive: 1, neutral: 1 });
    expect(latest.change).toEqual({
      previousScanId: scanIds[0],
      previousSeq: 1,
      comparable: { sameQuestions: true, sameEngines: false },
      // share of voice: scan 2 brand 2 of 3 mentions (0.6667), scan 1 brand 1 of 3 (0.3333)
      delta: { mentionRate: 0.5, averagePosition: -0.5, citationRate: 0.5, shareOfVoice: 0.3334 },
    });
  });

  it('filters by category and engine', async () => {
    const price = await getMetrics(t.ctx.db, { brandId, category: 'price' });
    expect(price.scans[0]!.metrics.answers.total).toBe(2);
    const quality = await getMetrics(t.ctx.db, { brandId, category: 'quality' });
    expect(quality.scans[0]!.metrics.answers.total).toBe(1);
    const openaiOnly = await getMetrics(t.ctx.db, { brandId, engines: ['openai'] });
    expect(openaiOnly.scans[0]!.metrics).toMatchObject({
      answers: { total: 1, analysed: 0, errored: 1 },
      mentionRate: null,
    });
  });

  it('labels results that include mock-engine answers (D65)', async () => {
    // Scan #2 ran on mock and openai: mock unless the filter leaves only openai answers.
    const all = await getMetrics(t.ctx.db, { brandId });
    expect(all.isMock).toBe(true);
    expect(all.scans[0]).toMatchObject({ seq: 2, isMock: true });
    const openaiOnly = await getMetrics(t.ctx.db, { brandId, engines: ['openai'] });
    expect(openaiOnly.isMock).toBe(false);
    expect(openaiOnly.scans[0]!.isMock).toBe(false);
  });

  it('lists finished scans in a date range, newest first, and skips running scans', async () => {
    const result = await getMetrics(t.ctx.db, {
      brandId,
      from: new Date(Date.now() - 3_600_000),
      limit: 10,
    });
    expect(result.scans.map((s) => s.seq)).toEqual([2, 1]);
    expect(result.scans[1]!.change).toBeNull();
    const future = await getMetrics(t.ctx.db, { brandId, from: new Date(Date.now() + 3_600_000) });
    expect(future.scans).toEqual([]);
  });

  it('returns a specific scan by id, even while it runs', async () => {
    const result = await getMetrics(t.ctx.db, { brandId, scanId: scanIds[2] });
    expect(result.scans[0]).toMatchObject({ seq: 3, status: 'running' });
    expect(result.scans[0]!.change?.previousSeq).toBe(2);
  });

  it('reports unknown brands and scans as not_found', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    await expect(getMetrics(t.ctx.db, { brandId: missing })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(getMetrics(t.ctx.db, { brandId, scanId: missing })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});
