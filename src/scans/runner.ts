/**
 * Runs one scan: every (question × engine) pair is asked, stored and extracted.
 *
 *   1. Mark the scan `running`.
 *   2. Skip pairs that already have an answer (a resumed scan after a crash or retry never pays
 *      twice), and extract any stored answer that has no extraction yet.
 *   3. Ask the remaining pairs in parallel. Each provider's concurrency limit (registry) and the
 *      judge's limit keep the rate in check. A failed call is stored as an answer with `error`;
 *      it never stops the scan.
 *   4. Finish: `completed` (no failures), `partial` (some), `failed` (no answer succeeded);
 *      `actual_cost_usd` = answers + extractions. Emit `scan.finished`.
 *
 * Safety net: if the money already spent in this scan reaches MAX_SCAN_COST_USD (the estimate
 * was too low), the remaining calls are not made; they are stored as failed answers and the
 * scan ends `partial`. Calls already in flight finish.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import {
  answers,
  brands,
  competitors,
  extractions,
  questions,
  scans,
  type Answer,
  type Brand,
  type Competitor,
  type Scan,
} from '../db/schema.js';
import { roundUsd } from '../engines/pricing.js';
import type { AnswerEngine, EngineId } from '../engines/types.js';
import type { ScanFinishedEvent } from './events.js';

export const COST_CAP_REACHED = 'Not asked: MAX_SCAN_COST_USD was reached during the scan';

const FINISHED: Scan['status'][] = ['completed', 'partial', 'failed'];

export async function runScanJob(ctx: AppContext, scanId: string): Promise<void> {
  const log = ctx.logger.child({ scanId });
  const scan = await ctx.db.query.scans.findFirst({ where: eq(scans.id, scanId) });
  if (!scan) throw new Error(`Scan ${scanId} not found`);
  if (FINISHED.includes(scan.status)) {
    log.info({ status: scan.status }, 'scan already finished; nothing to do');
    return;
  }

  await ctx.db
    .update(scans)
    .set({ status: 'running', startedAt: sql`coalesce(${scans.startedAt}, now())` })
    .where(eq(scans.id, scanId));

  const brand = await ctx.db.query.brands.findFirst({ where: eq(brands.id, scan.brandId) });
  if (!brand) throw new Error(`Brand ${scan.brandId} not found`);
  const comps = await ctx.db.select().from(competitors).where(eq(competitors.brandId, brand.id));
  const qs = await ctx.db.select().from(questions).where(inArray(questions.id, scan.questionIds));
  const engines = resolveEnginesForRun(ctx, scan, brand, comps);

  const existing = await ctx.db.select().from(answers).where(eq(answers.scanId, scanId));
  const done = new Set(existing.map((a) => pairKey(a.questionId, a.engine)));
  let spentUsd = await scanCostSoFar(ctx, scanId);

  const run = new ScanRun(ctx, scan, brand, comps, log);
  // Answers stored before a crash but not yet extracted.
  await run.extractMissing(existing);

  const tasks: Promise<void>[] = [];
  for (const q of qs) {
    for (const engineId of scan.engines) {
      if (done.has(pairKey(q.id, engineId))) continue;
      const engine = engines.get(engineId);
      tasks.push(
        (async () => {
          if (!engine.ok) {
            await run.storeFailure(q.id, engineId, engine.model, engine.reason);
            return;
          }
          if (spentUsd >= ctx.env.MAX_SCAN_COST_USD) {
            await run.storeFailure(q.id, engineId, engine.engine.model, COST_CAP_REACHED);
            return;
          }
          const cost = await run.askAndStore(q.id, q.text, engine.engine);
          spentUsd += cost;
        })(),
      );
    }
  }
  await Promise.all(tasks);

  const finished = await finishScan(ctx, scanId);
  log.info({ status: finished.status, actualCostUsd: finished.actualCostUsd }, 'scan finished');
  ctx.events.emit('scan.finished', finished);
}

type EngineSlot = { ok: true; engine: AnswerEngine } | { ok: false; model: string; reason: string };

function resolveEnginesForRun(
  ctx: AppContext,
  scan: Scan,
  brand: Brand,
  comps: Competitor[],
): { get(id: EngineId): EngineSlot } {
  const context = {
    scanSeq: scan.seq,
    brand: { name: brand.name, domains: brand.domains },
    competitors: comps.map((c) => ({ name: c.name, domains: c.domains })),
  };
  const slots = new Map<EngineId, EngineSlot>();
  for (const id of scan.engines) {
    // An engine available when the scan was queued may have lost its key since (restart).
    try {
      const [engine] = ctx.engines.forScan([id], context);
      if (!engine) throw new Error(`Engine "${id}" is not available`);
      slots.set(id, { ok: true, engine });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      slots.set(id, { ok: false, model: 'unavailable', reason });
    }
  }
  return { get: (id) => slots.get(id) ?? { ok: false, model: 'unavailable', reason: 'unknown' } };
}

const pairKey = (questionId: string, engine: EngineId) => `${questionId}|${engine}`;

class ScanRun {
  constructor(
    private readonly ctx: AppContext,
    private readonly scan: Scan,
    private readonly brand: Brand,
    private readonly comps: Competitor[],
    private readonly log: AppContext['logger'],
  ) {}

  /** Asks one question on one engine, stores the answer and its extraction. Returns the cost. */
  async askAndStore(questionId: string, text: string, engine: AnswerEngine): Promise<number> {
    const started = performance.now();
    try {
      const raw = await engine.ask(text, {
        country: this.brand.country,
        language: this.brand.language,
      });
      const [row] = await this.ctx.db
        .insert(answers)
        .values({
          scanId: this.scan.id,
          questionId,
          engine: engine.id,
          model: raw.model,
          rawText: raw.text,
          citations: raw.citations,
          searchQueries: raw.searchQueries ?? null,
          searched: raw.searched,
          rawResponse: raw.rawResponse,
          usage: raw.usage ?? null,
          latencyMs: Math.round(performance.now() - started),
          costUsd: raw.costUsd,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) return raw.costUsd; // another worker stored it first
      return raw.costUsd + (await this.extract(row));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.warn({ questionId, engine: engine.id, err: message }, 'answer failed');
      await this.storeFailure(questionId, engine.id, engine.model, message, started);
      return 0;
    }
  }

  async storeFailure(
    questionId: string,
    engine: EngineId,
    model: string,
    error: string,
    started?: number,
  ): Promise<void> {
    await this.ctx.db
      .insert(answers)
      .values({
        scanId: this.scan.id,
        questionId,
        engine,
        model,
        error: error.slice(0, 2000),
        searched: false,
        latencyMs: started === undefined ? null : Math.round(performance.now() - started),
      })
      .onConflictDoNothing();
  }

  /** Extracts stored, successful answers that have no extraction yet (resume after a crash). */
  async extractMissing(existing: Answer[]): Promise<void> {
    const ok = existing.filter((a) => a.error === null && a.rawText !== null);
    if (ok.length === 0) return;
    const extracted = await this.ctx.db
      .select({ answerId: extractions.answerId })
      .from(extractions)
      .where(
        inArray(
          extractions.answerId,
          ok.map((a) => a.id),
        ),
      );
    const have = new Set(extracted.map((e) => e.answerId));
    await Promise.all(ok.filter((a) => !have.has(a.id)).map((a) => this.extract(a)));
  }

  /** Extracts one answer and stores the row. Returns the extraction cost (0 on failure). */
  private async extract(answer: Answer): Promise<number> {
    try {
      const out = await this.ctx.extractor.extract({
        answerId: answer.id,
        answerText: answer.rawText ?? '',
        citations: answer.citations,
        brand: this.brand,
        competitors: this.comps,
      });
      await this.ctx.db
        .insert(extractions)
        .values({
          answerId: answer.id,
          brandMentioned: out.brandMentioned,
          brandPosition: out.brandPosition,
          brandCited: out.brandCited,
          sentiment: out.sentiment,
          competitorsMentioned: out.competitorsMentioned,
          citedDomains: out.citedDomains,
          extractorVersion: out.extractorVersion,
          costUsd: out.costUsd,
        })
        .onConflictDoNothing();
      return out.costUsd;
    } catch (err) {
      // The answer is kept; metrics report it as not extracted until extraction is re-run.
      this.log.error({ err, answerId: answer.id }, 'extraction failed');
      return 0;
    }
  }
}

async function scanCostSoFar(ctx: AppContext, scanId: string): Promise<number> {
  const [a] = await ctx.db
    .select({ total: sql<string>`coalesce(sum(${answers.costUsd}), 0)` })
    .from(answers)
    .where(eq(answers.scanId, scanId));
  const [e] = await ctx.db
    .select({ total: sql<string>`coalesce(sum(${extractions.costUsd}), 0)` })
    .from(extractions)
    .innerJoin(answers, eq(answers.id, extractions.answerId))
    .where(eq(answers.scanId, scanId));
  return Number(a?.total ?? 0) + Number(e?.total ?? 0);
}

/** Sets the final status and actual cost from what is stored. */
export async function finishScan(ctx: AppContext, scanId: string): Promise<ScanFinishedEvent> {
  const [counts] = await ctx.db
    .select({
      ok: sql<number>`count(*) filter (where ${answers.error} is null)`,
      failed: sql<number>`count(*) filter (where ${answers.error} is not null)`,
    })
    .from(answers)
    .where(eq(answers.scanId, scanId));
  const ok = Number(counts?.ok ?? 0);
  const failed = Number(counts?.failed ?? 0);
  const status: ScanFinishedEvent['status'] =
    ok === 0 ? 'failed' : failed > 0 ? 'partial' : 'completed';
  const actualCostUsd = roundUsd(await scanCostSoFar(ctx, scanId));

  const [scan] = await ctx.db
    .update(scans)
    .set({
      status,
      actualCostUsd,
      finishedAt: sql`now()`,
      error: ok === 0 ? `No answer succeeded (${failed} failed)` : null,
    })
    .where(eq(scans.id, scanId))
    .returning();
  if (!scan) throw new Error(`Scan ${scanId} not found`);
  return { scanId, brandId: scan.brandId, seq: scan.seq, status, actualCostUsd };
}

/** Marks a scan failed when its job ran out of attempts (e.g. the database kept failing). */
export async function markScanFailed(
  ctx: AppContext,
  scanId: string,
  error: string,
): Promise<void> {
  const [scan] = await ctx.db
    .update(scans)
    .set({
      status: 'failed',
      error: `Scan job failed: ${error}`.slice(0, 2000),
      finishedAt: sql`now()`,
    })
    .where(and(eq(scans.id, scanId), isNull(scans.finishedAt)))
    .returning();
  if (scan) {
    ctx.events.emit('scan.finished', {
      scanId,
      brandId: scan.brandId,
      seq: scan.seq,
      status: 'failed',
      actualCostUsd: scan.actualCostUsd ?? 0,
    });
  }
}
