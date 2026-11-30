/**
 * The core loop on a real database with the mock engine and mock extractor: brand → competitors
 * → questions → estimate → run_scan → worker → answers + extractions → metrics. Also the cost
 * cap, partial/failed scans, resume after a crash, and question immutability.
 */
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { answers, extractions, scans } from '../../src/db/schema.js';
import { addCompetitors, createBrand, getBrand, listBrands } from '../../src/services/brands.js';
import { getMetrics } from '../../src/services/metrics.js';
import * as questionService from '../../src/services/questions.js';
import { estimateScanCost, getScanStatus, runScan } from '../../src/services/scans.js';
import { runScanJob } from '../../src/scans/runner.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

const QUESTIONS = [
  { text: 'Best banner printing in Melbourne?', category: 'banners' },
  { text: 'Who prints corflute signs in Brisbane?', category: 'signage' },
  { text: 'Cheap pull-up banners in Australia?', category: 'banners' },
  { text: 'Trade show displays printed in Sydney?', category: 'displays' },
];

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

async function setup(overrides: Record<string, string> = {}) {
  t = await createTestApp(overrides);
  const brand = await createBrand(t.ctx, {
    name: 'Vivid Ads',
    domains: ['https://www.VividAds.com.au/'],
  });
  await addCompetitors(t.ctx, brand.id, [
    { name: 'Competitor One', domains: ['competitor-one.example'] },
    { name: 'Competitor Two', domains: ['competitor-two.example'] },
  ]);
  const { created } = await questionService.addQuestions(t.ctx, brand.id, QUESTIONS);
  return { t, brand, questions: created };
}

describe('brands and questions', () => {
  it('normalises domains and rejects duplicate names', async () => {
    const { t, brand } = await setup();
    expect(brand.domains).toEqual(['vividads.com.au']);
    await expect(createBrand(t.ctx, { name: 'VIVID ADS' })).rejects.toMatchObject({
      code: 'conflict',
    });
    await expect(
      createBrand(t.ctx, { name: 'X', domains: ['not a domain'] }),
    ).rejects.toMatchObject({ code: 'validation_error' });
    await expect(
      addCompetitors(t.ctx, brand.id, [{ name: 'competitor one' }]),
    ).rejects.toMatchObject({ code: 'conflict' });
    const detail = await getBrand(t.ctx, brand.id);
    expect(detail.competitors.map((c) => c.name)).toEqual(['Competitor One', 'Competitor Two']);
  });

  it('keeps question wording immutable: skip duplicates, deactivate, add new wording', async () => {
    const { t, brand, questions } = await setup();
    // The service has no way to edit wording, by design (D10).
    expect(Object.keys(questionService).sort()).toEqual([
      'addQuestions',
      'deactivateQuestion',
      'listQuestions',
    ]);
    const again = await questionService.addQuestions(t.ctx, brand.id, [
      { text: '  best BANNER printing in   Melbourne? ' },
      { text: 'New question in Perth?' },
      { text: 'new question in perth?' },
    ]);
    expect(again.created.map((q) => q.text)).toEqual(['New question in Perth?']);
    expect(again.skipped).toEqual([
      {
        text: 'best BANNER printing in Melbourne?',
        reason: 'duplicate',
        existingQuestionId: questions[0]!.id,
      },
      { text: 'new question in perth?', reason: 'duplicate', existingQuestionId: null },
    ]);

    const old = await questionService.deactivateQuestion(t.ctx, brand.id, questions[0]!.id);
    expect(old).toMatchObject({ active: false });
    expect(old.deactivatedAt).toBeInstanceOf(Date);
    const reworded = await questionService.addQuestions(t.ctx, brand.id, [
      { text: 'Best banner printing in Melbourne?' },
    ]);
    expect(reworded.created).toHaveLength(1);
    expect(reworded.created[0]!.id).not.toBe(questions[0]!.id);
    const active = await questionService.listQuestions(t.ctx, brand.id);
    expect(active).toHaveLength(5);
    const inactive = await questionService.listQuestions(t.ctx, brand.id, { active: false });
    expect(inactive.map((q) => q.id)).toEqual([questions[0]!.id]);
  });
});

describe('estimate', () => {
  it('shows one line per engine and extraction as its own line', async () => {
    const { t, brand } = await setup({ MOCK_COST_PER_CALL_USD: '0.02' });
    const estimate = await estimateScanCost(t.ctx, { brandId: brand.id });
    expect(estimate).toMatchObject({
      engines: ['mock'],
      questionCount: 4,
      totalUsd: 0.08,
      maxScanCostUsd: 15,
      withinCap: true,
      lines: [
        {
          kind: 'answers',
          engine: 'mock',
          model: 'mock-1',
          units: 4,
          unitCostUsd: 0.02,
          costUsd: 0.08,
        },
        {
          kind: 'extraction',
          provider: 'mock',
          model: 'mock-judge-1',
          units: 4,
          unitCostUsd: 0,
          costUsd: 0,
        },
      ],
    });
  });

  it('rejects unknown or unavailable engines and foreign questions', async () => {
    const { t, brand } = await setup();
    await expect(
      estimateScanCost(t.ctx, { brandId: brand.id, engines: ['openai'] }),
    ).rejects.toMatchObject({ code: 'no_engines_available' });
    await expect(
      estimateScanCost(t.ctx, {
        brandId: brand.id,
        questionIds: ['00000000-0000-4000-8000-000000000000'],
      }),
    ).rejects.toMatchObject({ code: 'validation_error' });
  });
});

describe('run_scan', () => {
  it('runs the full loop and reports metrics, with change between scans', async () => {
    const { t, brand } = await setup({ MOCK_DRIFT: '1' });
    const finished: string[] = [];
    t.ctx.events.on('scan.finished', (e) => finished.push(`${e.seq}:${e.status}`));

    const started = await runScan(t.ctx, { brandId: brand.id, triggeredBy: 'api' });
    expect(started).toMatchObject({ seq: 1, status: 'queued' });
    expect((await getScanStatus(t.ctx, started.scanId)).status).toBe('queued');

    expect(await t.worker.drain()).toBe(1);
    const status = await getScanStatus(t.ctx, started.scanId);
    expect(status).toMatchObject({
      status: 'completed',
      progress: { expectedAnswers: 4, answered: 4, failed: 0 },
      actualCostUsd: 0,
    });
    expect(status.finishedAt).toBeInstanceOf(Date);

    const stored = await t.ctx.db.select().from(answers).where(eq(answers.scanId, started.scanId));
    expect(stored).toHaveLength(4);
    expect(stored.every((a) => a.searched && a.rawText && a.latencyMs !== null)).toBe(true);
    const ex = await t.ctx.db.select().from(extractions);
    expect(ex).toHaveLength(4);
    expect(new Set(ex.map((e) => e.extractorVersion))).toEqual(new Set(['1+mock']));

    const second = await runScan(t.ctx, { brandId: brand.id, triggeredBy: 'mcp' });
    expect(second.seq).toBe(2);
    await t.worker.drain();
    expect(finished).toEqual(['1:completed', '2:completed']);

    const metrics = await getMetrics(t.ctx.db, { brandId: brand.id });
    const latest = metrics.scans[0]!;
    expect(latest.seq).toBe(2);
    expect(latest.metrics.answers.analysed).toBe(4);
    expect(latest.change).toMatchObject({
      previousSeq: 1,
      comparable: { sameQuestions: true, sameEngines: true },
    });

    const summary = await listBrands(t.ctx);
    expect(summary[0]).toMatchObject({
      competitorCount: 2,
      activeQuestionCount: 4,
      latestScan: { seq: 2, status: 'completed' },
    });
  });

  it('refuses a scan whose estimate is above MAX_SCAN_COST_USD', async () => {
    const { t, brand } = await setup({ MOCK_COST_PER_CALL_USD: '1', MAX_SCAN_COST_USD: '3' });
    const err: unknown = await runScan(t.ctx, { brandId: brand.id, triggeredBy: 'api' }).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      code: 'cost_cap_exceeded',
      details: { estimate: { totalUsd: 4, maxScanCostUsd: 3, withinCap: false } },
    });
    expect(await t.ctx.db.select().from(scans)).toHaveLength(0);
    // A smaller scan fits.
    const qs = await questionService.listQuestions(t.ctx, brand.id);
    const ok = await runScan(t.ctx, {
      brandId: brand.id,
      questionIds: qs.slice(0, 3).map((q) => q.id),
      triggeredBy: 'api',
    });
    await t.worker.drain();
    expect((await getScanStatus(t.ctx, ok.scanId)).actualCostUsd).toBe(3);
  });

  it('ends partial when some answers fail, and failed when all do', async () => {
    const half = await setup({ MOCK_FAILURE_RATE: '0.5' });
    const s = await runScan(half.t.ctx, { brandId: half.brand.id, triggeredBy: 'api' });
    await half.t.worker.drain();
    const status = await getScanStatus(half.t.ctx, s.scanId);
    // The mock's failures are deterministic per question and scan, so this split is stable.
    expect(status.status).toBe('partial');
    expect(status.progress.answered).toBeGreaterThan(0);
    expect(status.progress.failed).toBeGreaterThan(0);
    expect(status.progress.answered + status.progress.failed).toBe(4);
    await half.t.close();

    const all = await setup({ MOCK_FAILURE_RATE: '1' });
    const s2 = await runScan(all.t.ctx, { brandId: all.brand.id, triggeredBy: 'api' });
    await all.t.worker.drain();
    expect(await getScanStatus(all.t.ctx, s2.scanId)).toMatchObject({
      status: 'failed',
      progress: { answered: 0, failed: 4 },
      error: 'No answer succeeded (4 failed)',
    });
    const metrics = await getMetrics(all.t.ctx.db, { brandId: all.brand.id, scanId: s2.scanId });
    expect(metrics.scans[0]!.metrics).toMatchObject({
      answers: { total: 4, errored: 4, analysed: 0 },
      mentionRate: null,
    });
  });

  it('resumes after a crash without asking stored answers again', async () => {
    const { t, brand } = await setup();
    const s = await runScan(t.ctx, { brandId: brand.id, triggeredBy: 'api' });
    // First run completes; then pretend the worker died after 2 answers: drop the rest.
    await runScanJob(t.ctx, s.scanId);
    const stored = await t.ctx.db.select().from(answers).where(eq(answers.scanId, s.scanId));
    const keep = stored.slice(0, 2);
    for (const a of stored.slice(2)) {
      await t.ctx.db.delete(extractions).where(eq(extractions.answerId, a.id));
      await t.ctx.db.delete(answers).where(eq(answers.id, a.id));
    }
    // One kept answer also lost its extraction.
    await t.ctx.db.delete(extractions).where(eq(extractions.answerId, keep[0]!.id));
    await t.ctx.db
      .update(scans)
      .set({ status: 'running', finishedAt: null })
      .where(eq(scans.id, s.scanId));

    await runScanJob(t.ctx, s.scanId);
    const after = await t.ctx.db.select().from(answers).where(eq(answers.scanId, s.scanId));
    expect(after).toHaveLength(4);
    expect(after.filter((a) => keep.some((k) => k.id === a.id))).toHaveLength(2);
    expect(await t.ctx.db.select().from(extractions)).toHaveLength(4);
    expect((await getScanStatus(t.ctx, s.scanId)).status).toBe('completed');
  });

  it('stops calling engines once actual spend reaches the cap during a run', async () => {
    const { t, brand } = await setup({ MOCK_COST_PER_CALL_USD: '1', MAX_SCAN_COST_USD: '10' });
    const s = await runScan(t.ctx, { brandId: brand.id, triggeredBy: 'api' });
    // Simulate an estimate that was too low: 10 dollars already spent in this scan.
    const qs = await questionService.listQuestions(t.ctx, brand.id);
    await t.ctx.db.insert(answers).values({
      scanId: s.scanId,
      questionId: qs[0]!.id,
      engine: 'mock',
      model: 'mock-1',
      rawText: 'earlier answer',
      costUsd: 10,
      searched: true,
    });
    await t.worker.drain();
    const rows = await t.ctx.db.select().from(answers).where(eq(answers.scanId, s.scanId));
    const skipped = rows.filter((r) => r.skipReason === 'cost_cap');
    expect(skipped).toHaveLength(3);
    expect(skipped.every((r) => r.error === null && r.rawText === null)).toBe(true);
    expect(await getScanStatus(t.ctx, s.scanId)).toMatchObject({
      status: 'partial',
      stopReason: 'cost_cap',
      progress: { expectedAnswers: 4, answered: 1, failed: 0, skipped: 3 },
      error: null,
    });
  });

  it('skips the remaining calls when spend reaches the cap mid-run, and keeps them out of metrics', async () => {
    // The estimate ($1 × 4 = $4) fits a $10 cap, so the scan is accepted...
    const { t, brand } = await setup({ MOCK_COST_PER_CALL_USD: '1', MAX_SCAN_COST_USD: '10' });
    const finished: unknown[] = [];
    t.ctx.events.on('scan.finished', (e) => finished.push(e));
    const s = await runScan(t.ctx, { brandId: brand.id, triggeredBy: 'api' });
    // ...then the cap drops to $2 before the worker runs (standing in for an estimate that was
    // too low). The mock engine takes one call at a time, so the check runs before each call.
    t.ctx.env.MAX_SCAN_COST_USD = 2;
    await t.worker.drain();

    const status = await getScanStatus(t.ctx, s.scanId);
    expect(status).toMatchObject({
      status: 'partial',
      stopReason: 'cost_cap',
      progress: { expectedAnswers: 4, answered: 2, failed: 0, skipped: 2 },
      actualCostUsd: 2,
      error: null,
    });
    expect(finished).toEqual([
      expect.objectContaining({ status: 'partial', stopReason: 'cost_cap', actualCostUsd: 2 }),
    ]);

    const metrics = await getMetrics(t.ctx.db, { brandId: brand.id, scanId: s.scanId });
    const m = metrics.scans[0]!.metrics;
    expect(m.answers).toMatchObject({ total: 4, analysed: 2, errored: 0, skipped: 2 });
    // Rates are over the 2 analysed answers only.
    expect(m.byEngine).toEqual([expect.objectContaining({ engine: 'mock', analysed: 2 })]);
  });
});
