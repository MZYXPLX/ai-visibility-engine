/**
 * Metrics service: loads a brand's scans and their answers, applies the filters and computes
 * metrics (src/metrics/compute.ts), each with the change vs the previous scan.
 *
 * Scan selection:
 *   - `scanId` given        → that scan (any status, so a running scan can be inspected)
 *   - otherwise             → finished scans (completed | partial), newest first, created within
 *                             `from`/`to` when given; `limit` scans (default 1, i.e. the latest)
 * "Previous scan" is the brand's latest finished scan with a lower sequence number. It is
 * computed with the same engine and category filters, and `comparable` says whether the two
 * scans asked the same questions on the same engines.
 *
 * For each answer the newest extraction row is used, so re-running extraction with a newer
 * extractor version updates the metrics without touching the old rows.
 */
import { and, asc, desc, eq, gte, inArray, lt, lte, type SQL } from 'drizzle-orm';
import type { EngineId } from '../config/env.js';
import type { Db } from '../db/client.js';
import {
  answers,
  brands,
  competitors,
  extractions,
  questions,
  scans,
  type Brand,
  type Scan,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import {
  computeMetrics,
  diffMetrics,
  type MetricsAnswerRow,
  type MetricsDelta,
  type MetricsExtraction,
  type MetricsSubject,
  type ScanMetrics,
} from '../metrics/compute.js';

const FINISHED: Scan['status'][] = ['completed', 'partial'];
export const MAX_METRICS_SCANS = 100;

export interface MetricsQuery {
  brandId: string;
  scanId?: string | undefined;
  /** Only answers from these engines. */
  engines?: EngineId[] | undefined;
  /** Only answers to questions in this category. */
  category?: string | undefined;
  /** Scans created at or after / at or before these times. Ignored when scanId is given. */
  from?: Date | undefined;
  to?: Date | undefined;
  /** How many scans to return (newest first). Default 1. */
  limit?: number | undefined;
  /** How many top cited domains per scan. Default 10. */
  topDomains?: number | undefined;
}

export interface ScanChange {
  previousScanId: string;
  previousSeq: number;
  /** Same question snapshot and same engines as the previous scan. */
  comparable: { sameQuestions: boolean; sameEngines: boolean };
  delta: MetricsDelta;
}

/** Engines whose answers a result covers: the scan's engines, narrowed by the engines filter. */
export function enginesInScope(
  scanEngines: EngineId[],
  filter: EngineId[] | undefined,
): EngineId[] {
  return filter && filter.length > 0 ? scanEngines.filter((e) => filter.includes(e)) : scanEngines;
}

export interface ScanMetricsResult {
  scanId: string;
  seq: number;
  status: Scan['status'];
  engines: EngineId[];
  /** True when the answers in scope include mock-engine answers (D65). */
  isMock: boolean;
  createdAt: Date;
  finishedAt: Date | null;
  metrics: ScanMetrics;
  /** null for the brand's first finished scan. */
  change: ScanChange | null;
}

export interface MetricsResult {
  brandId: string;
  /** True when any scan in the result includes mock-engine answers (D65). */
  isMock: boolean;
  scans: ScanMetricsResult[];
}

/** The brand and its competitors, as the metrics maths needs them. Throws not_found. */
export async function loadSubject(
  db: Db,
  brandId: string,
): Promise<{ brand: Brand; subject: MetricsSubject }> {
  const brand = await db.query.brands.findFirst({ where: eq(brands.id, brandId) });
  if (!brand) throw new AppError('not_found', `Brand ${brandId} not found`);
  const comps = await db
    .select()
    .from(competitors)
    .where(eq(competitors.brandId, brand.id))
    .orderBy(asc(competitors.createdAt), asc(competitors.name));
  return {
    brand,
    subject: {
      brandDomains: brand.domains,
      competitors: comps.map((c) => ({ id: c.id, name: c.name, domains: c.domains })),
    },
  };
}

export async function getMetrics(db: Db, query: MetricsQuery): Promise<MetricsResult> {
  const { brand, subject } = await loadSubject(db, query.brandId);

  const selected = await selectScans(db, query);
  const results: ScanMetricsResult[] = [];
  for (const scan of selected) {
    const metrics = computeMetrics(await loadRows(db, scan.id, query), subject, {
      topDomains: query.topDomains,
    });
    const previous = await db.query.scans.findFirst({
      where: and(
        eq(scans.brandId, brand.id),
        lt(scans.seq, scan.seq),
        inArray(scans.status, FINISHED),
      ),
      orderBy: desc(scans.seq),
    });
    let change: ScanChange | null = null;
    if (previous) {
      const prevMetrics = computeMetrics(await loadRows(db, previous.id, query), subject);
      change = {
        previousScanId: previous.id,
        previousSeq: previous.seq,
        comparable: {
          sameQuestions: sameSet(scan.questionIds, previous.questionIds),
          sameEngines: sameSet(scan.engines, previous.engines),
        },
        delta: diffMetrics(metrics, prevMetrics),
      };
    }
    results.push({
      scanId: scan.id,
      seq: scan.seq,
      status: scan.status,
      engines: scan.engines,
      isMock: enginesInScope(scan.engines, query.engines).includes('mock'),
      createdAt: scan.createdAt,
      finishedAt: scan.finishedAt,
      metrics,
      change,
    });
  }
  return { brandId: brand.id, isMock: results.some((r) => r.isMock), scans: results };
}

/** The scans a metrics or sources query is about (see the selection rules at the top). */
export async function selectScans(
  db: Db,
  query: Pick<MetricsQuery, 'brandId' | 'scanId' | 'from' | 'to' | 'limit'>,
): Promise<Scan[]> {
  if (query.scanId) {
    const scan = await db.query.scans.findFirst({
      where: and(eq(scans.id, query.scanId), eq(scans.brandId, query.brandId)),
    });
    if (!scan) throw new AppError('not_found', `Scan ${query.scanId} not found for this brand`);
    return [scan];
  }
  const conditions: SQL[] = [eq(scans.brandId, query.brandId), inArray(scans.status, FINISHED)];
  if (query.from) conditions.push(gte(scans.createdAt, query.from));
  if (query.to) conditions.push(lte(scans.createdAt, query.to));
  return db
    .select()
    .from(scans)
    .where(and(...conditions))
    .orderBy(desc(scans.seq))
    .limit(Math.min(Math.max(query.limit ?? 1, 1), MAX_METRICS_SCANS));
}

/** One scan's answers after the engine/category filters, each with its newest extraction. */
export async function loadRows(
  db: Db,
  scanId: string,
  filters: Pick<MetricsQuery, 'engines' | 'category'>,
): Promise<MetricsAnswerRow[]> {
  const conditions: SQL[] = [eq(answers.scanId, scanId)];
  if (filters.engines && filters.engines.length > 0) {
    conditions.push(inArray(answers.engine, filters.engines));
  }
  if (filters.category) conditions.push(eq(questions.category, filters.category));

  const rows = await db
    .select({
      id: answers.id,
      engine: answers.engine,
      error: answers.error,
      skipReason: answers.skipReason,
      searched: answers.searched,
    })
    .from(answers)
    .innerJoin(questions, eq(questions.id, answers.questionId))
    .where(and(...conditions));
  if (rows.length === 0) return [];

  const extractionRows = await db
    .select()
    .from(extractions)
    .where(
      inArray(
        extractions.answerId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(desc(extractions.createdAt), desc(extractions.id));
  const latest = new Map<string, MetricsExtraction>();
  for (const e of extractionRows) if (!latest.has(e.answerId)) latest.set(e.answerId, e);

  return rows.map((r) => ({
    engine: r.engine,
    error: r.error,
    skipReason: r.skipReason,
    searched: r.searched,
    extraction: latest.get(r.id) ?? null,
  }));
}

function sameSet<T>(a: readonly T[], b: readonly T[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}
