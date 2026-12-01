/**
 * Scans: estimate the cost, start a scan (asynchronously, through the job queue), read status.
 *
 * Cost cap: run_scan computes the same estimate as estimate_scan_cost and refuses with
 * `cost_cap_exceeded` when the total is above MAX_SCAN_COST_USD. The total includes the
 * extraction calls (D3), shown as their own line next to one line per engine (D38, D47).
 */
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import type { EngineId } from '../config/env.js';
import type { AppContext } from '../context.js';
import { answers, jobs, questions, scans, type Question, type Scan } from '../db/schema.js';
import { roundUsd } from '../engines/pricing.js';
import { AppError } from '../errors.js';
import { requireBrand } from './brands.js';

export const SCAN_JOB_TYPE = 'scan.run';

export interface ScanRequest {
  brandId: string;
  /** Engines to ask. Default: every available engine. */
  engines?: EngineId[] | undefined;
  /** Questions to ask (must be active and belong to the brand). Default: every active question. */
  questionIds?: string[] | undefined;
}

export interface AnswerCostLine {
  kind: 'answers';
  engine: EngineId;
  model: string;
  /** Number of questions asked on this engine. */
  units: number;
  unitCostUsd: number;
  costUsd: number;
}

export interface ExtractionCostLine {
  kind: 'extraction';
  /** LLM extractor in use, or "deterministic" (free). */
  provider: 'openai' | 'gemini' | 'mock' | 'deterministic';
  model: string | null;
  /** Number of answers to extract (questions × engines). */
  units: number;
  unitCostUsd: number;
  costUsd: number;
}

export interface ScanEstimate {
  brandId: string;
  engines: EngineId[];
  questionCount: number;
  /** One line per engine, then one line for extraction. */
  lines: (AnswerCostLine | ExtractionCostLine)[];
  totalUsd: number;
  maxScanCostUsd: number;
  withinCap: boolean;
  /**
   * Every known engine that will not run in this scan, with the reason: unavailable on this
   * server (no API key, not enabled, unpriced model) or available but not requested.
   */
  enginesNotRunning: { id: EngineId; reason: string }[];
  /** True when the mock engine is among the engines: its answers are made up (D65). */
  isMock: boolean;
  /** How the numbers were made, for people checking them. */
  basis: string;
}

interface ResolvedScan {
  estimate: ScanEstimate;
  questions: Question[];
}

async function resolveScan(ctx: AppContext, req: ScanRequest): Promise<ResolvedScan> {
  await requireBrand(ctx, req.brandId);
  const engineIds = resolveEngines(ctx, req.engines);
  const qs = await resolveQuestions(ctx, req.brandId, req.questionIds);

  const lines: ScanEstimate['lines'] = ctx.engines.forScan(engineIds).map((engine) => ({
    kind: 'answers',
    engine: engine.id,
    model: engine.model,
    units: qs.length,
    unitCostUsd: roundUsd(engine.estimateCostUsd(1)),
    costUsd: roundUsd(engine.estimateCostUsd(qs.length)),
  }));
  const judge = ctx.extractor.judge;
  const answerCount = qs.length * engineIds.length;
  lines.push({
    kind: 'extraction',
    provider: judge?.provider ?? 'deterministic',
    model: judge?.model ?? null,
    units: answerCount,
    unitCostUsd: roundUsd(ctx.extractor.estimateCostUsd(1)),
    costUsd: roundUsd(ctx.extractor.estimateCostUsd(answerCount)),
  });

  const totalUsd = roundUsd(lines.reduce((sum, l) => sum + l.costUsd, 0));
  return {
    questions: qs,
    estimate: {
      brandId: req.brandId,
      engines: engineIds,
      questionCount: qs.length,
      lines,
      totalUsd,
      maxScanCostUsd: ctx.env.MAX_SCAN_COST_USD,
      withinCap: totalUsd <= ctx.env.MAX_SCAN_COST_USD,
      enginesNotRunning: ctx.engines.catalog
        .filter((e) => !engineIds.includes(e.id))
        .map((e) => ({
          id: e.id,
          reason: e.reason ?? 'available, but not requested for this scan',
        })),
      isMock: engineIds.includes('mock'),
      basis: `Per-question token and search assumptions and prices from the pricing file (as of ${ctx.pricing.asOf}); actual cost depends on answer length and searches.`,
    },
  };
}

function resolveEngines(ctx: AppContext, requested: EngineId[] | undefined): EngineId[] {
  const available = ctx.engines.availableIds;
  if (!requested || requested.length === 0) {
    if (available.length === 0) {
      throw new AppError('no_engines_available', 'No answer engine is available', {
        unavailable: ctx.engines.catalog.map((e) => ({ id: e.id, reason: e.reason })),
      });
    }
    return [...available];
  }
  const ids = [...new Set(requested)];
  const missing = ids.filter((id) => !available.includes(id));
  if (missing.length > 0) {
    const reasons = missing.map((id) => ({
      id,
      reason: ctx.engines.catalog.find((e) => e.id === id)?.reason ?? 'unknown engine',
    }));
    throw new AppError(
      'no_engines_available',
      `Engine(s) not available: ${reasons.map((r) => `${r.id} (${r.reason})`).join('; ')}`,
      { unavailable: reasons, available },
    );
  }
  return ids;
}

async function resolveQuestions(
  ctx: AppContext,
  brandId: string,
  questionIds: string[] | undefined,
): Promise<Question[]> {
  const conditions = [eq(questions.brandId, brandId), eq(questions.active, true)];
  if (questionIds && questionIds.length > 0) {
    conditions.push(inArray(questions.id, [...new Set(questionIds)]));
  }
  const rows = await ctx.db
    .select()
    .from(questions)
    .where(and(...conditions))
    .orderBy(asc(questions.createdAt), asc(questions.id));
  if (questionIds && questionIds.length > 0) {
    const found = new Set(rows.map((q) => q.id));
    const bad = [...new Set(questionIds)].filter((id) => !found.has(id));
    if (bad.length > 0) {
      throw new AppError(
        'validation_error',
        'Some questions are unknown, inactive or belong to another brand',
        { questionIds: bad },
      );
    }
  }
  if (rows.length === 0) {
    throw new AppError('validation_error', 'The brand has no active questions to ask');
  }
  return rows;
}

export async function estimateScanCost(ctx: AppContext, req: ScanRequest): Promise<ScanEstimate> {
  return (await resolveScan(ctx, req)).estimate;
}

export interface StartedScan {
  scanId: string;
  seq: number;
  status: 'queued';
  /** True when the scan uses the mock engine (D65). */
  isMock: boolean;
  estimate: ScanEstimate;
}

/**
 * Starts a scan and returns immediately. The scan row and its job are inserted in one
 * transaction; the worker picks the job up (src/queue/worker.ts) and runs src/scans/runner.ts.
 */
export async function runScan(
  ctx: AppContext,
  req: ScanRequest & { triggeredBy: Scan['triggeredBy'] },
): Promise<StartedScan> {
  const { estimate, questions: qs } = await resolveScan(ctx, req);
  if (!estimate.withinCap) {
    throw new AppError(
      'cost_cap_exceeded',
      `Estimated cost $${estimate.totalUsd.toFixed(2)} is above the server's per-scan cost limit of $${estimate.maxScanCostUsd.toFixed(2)}, set by the operator. Ask fewer questions (questionIds) or engines (engines), or ask the operator to raise the limit.`,
      { estimate },
    );
  }

  const scan = await ctx.db.transaction(async (tx) => {
    // Serialise seq allocation per brand (concurrent run_scan calls get 1, 2, … not a clash).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${req.brandId}))`);
    const [{ next } = { next: 1 }] = await tx
      .select({ next: sql<number>`coalesce(max(${scans.seq}), 0) + 1` })
      .from(scans)
      .where(eq(scans.brandId, req.brandId));
    const [row] = await tx
      .insert(scans)
      .values({
        brandId: req.brandId,
        seq: Number(next),
        status: 'queued',
        engines: estimate.engines,
        questionIds: qs.map((q) => q.id),
        questionCount: qs.length,
        estimatedCostUsd: estimate.totalUsd,
        triggeredBy: req.triggeredBy,
      })
      .returning();
    if (!row) throw new Error('insert returned no row');
    await tx.insert(jobs).values({
      type: SCAN_JOB_TYPE,
      payload: { scanId: row.id },
      maxAttempts: ctx.env.JOB_MAX_ATTEMPTS,
    });
    return row;
  });

  ctx.logger.info(
    { scanId: scan.id, brandId: scan.brandId, seq: scan.seq, estimateUsd: estimate.totalUsd },
    'scan queued',
  );
  return { scanId: scan.id, seq: scan.seq, status: 'queued', isMock: estimate.isMock, estimate };
}

export interface ScanStatus {
  scanId: string;
  brandId: string;
  seq: number;
  status: Scan['status'];
  engines: EngineId[];
  /** True when the scan uses the mock engine: its answers are made up (D65). */
  isMock: boolean;
  questionCount: number;
  /**
   * Why the scan stopped before asking every pair. 'cost_cap' = the actual spend reached
   * MAX_SCAN_COST_USD mid-scan; the calls not made are counted in progress.skipped.
   */
  stopReason: 'cost_cap' | null;
  progress: {
    /** questions × engines */
    expectedAnswers: number;
    answered: number;
    /** Calls that failed after retries. */
    failed: number;
    /** Calls not made because the scan stopped at the cost cap (not errors). */
    skipped: number;
  };
  estimatedCostUsd: number;
  /** Set when the scan finishes. */
  actualCostUsd: number | null;
  error: string | null;
  triggeredBy: Scan['triggeredBy'];
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export async function getScanStatus(ctx: AppContext, scanId: string): Promise<ScanStatus> {
  const scan = await ctx.db.query.scans.findFirst({ where: eq(scans.id, scanId) });
  if (!scan) throw new AppError('not_found', `Scan ${scanId} not found`);
  const [counts] = await ctx.db
    .select({ total: count(), failed: count(answers.error), skipped: count(answers.skipReason) })
    .from(answers)
    .where(eq(answers.scanId, scanId));
  const total = counts?.total ?? 0;
  const failed = counts?.failed ?? 0;
  const skipped = counts?.skipped ?? 0;
  return {
    scanId: scan.id,
    brandId: scan.brandId,
    seq: scan.seq,
    status: scan.status,
    stopReason: scan.stopReason,
    engines: scan.engines,
    isMock: scan.engines.includes('mock'),
    questionCount: scan.questionCount,
    progress: {
      expectedAnswers: scan.questionCount * scan.engines.length,
      answered: total - failed - skipped,
      failed,
      skipped,
    },
    estimatedCostUsd: scan.estimatedCostUsd,
    actualCostUsd: scan.actualCostUsd,
    error: scan.error,
    triggeredBy: scan.triggeredBy,
    createdAt: scan.createdAt,
    startedAt: scan.startedAt,
    finishedAt: scan.finishedAt,
  };
}
