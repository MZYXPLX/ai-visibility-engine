/**
 * Metrics maths: pure functions over one set of answers (one scan, after filters).
 * Definitions and limits are documented for people in docs/metrics.md.
 *
 * Denominators: only "analysed" answers count, meaning answers that succeeded and have an
 * extraction. Failed answers are excluded and reported in `answers.errored`, so an outage
 * never looks like a drop in visibility. Calls skipped at the cost cap are excluded the same way
 * and reported in `answers.skipped` (D53).
 *
 * Share of voice counts answers, not occurrences (D9): each entity is either in an answer or
 * not. Top cited domains count answers too: a domain cited three times in one answer counts once.
 */
import type { EngineId } from '../config/env.js';
import type { CompetitorMention, Extraction } from '../db/schema.js';
import { registrableDomain } from '../extraction/domains.js';

export type MetricsExtraction = Pick<
  Extraction,
  'brandMentioned' | 'brandPosition' | 'brandCited' | 'sentiment' | 'citedDomains'
> & { competitorsMentioned: CompetitorMention[] };

export interface MetricsAnswerRow {
  engine: EngineId;
  /** Set when the call failed; the answer is then excluded from every rate. */
  error: string | null;
  /** Set when the call was not made (cost cap); excluded from every rate, not an error. */
  skipReason: 'cost_cap' | null;
  searched: boolean;
  /** Latest extraction for the answer; null if extraction has not run. */
  extraction: MetricsExtraction | null;
}

export interface MetricsSubject {
  brandDomains: readonly string[];
  competitors: readonly { id: string; name: string; domains: readonly string[] }[];
}

export interface DomainCount {
  domain: string;
  /** Number of analysed answers citing this domain. */
  answers: number;
  /** Whose domain it is, when it belongs to the brand or a tracked competitor. */
  owner: 'brand' | 'competitor' | null;
  competitorId: string | null;
}

export interface SentimentBreakdown {
  positive: number;
  neutral: number;
  negative: number;
  not_mentioned: number;
  /** Brand mentioned, but tone not scored (no LLM extractor, or it failed). D16. */
  not_scored: number;
}

export interface ScanMetrics {
  answers: {
    /** Answers in scope (after filters). */
    total: number;
    /** Succeeded and extracted: the denominator of every rate. */
    analysed: number;
    /** Failed calls, excluded from the rates. */
    errored: number;
    /** Calls not made because the scan stopped at the cost cap, excluded from the rates. */
    skipped: number;
    /** Succeeded but not extracted yet, excluded from the rates. */
    notExtracted: number;
    /** Analysed answers where the engine did not run a web search. */
    notSearched: number;
  };
  /** Share of analysed answers that mention the brand (0..1); null when nothing was analysed. */
  mentionRate: number | null;
  /**
   * Mean brand position when mentioned. Position = the brand's rank among the tracked businesses
   * (brand + competitors) mentioned in that answer, 1 = named first (D8).
   */
  averagePosition: number | null;
  /** Share of analysed answers citing one of the brand's own domains. */
  citationRate: number | null;
  shareOfVoice: {
    /**
     * Sum of the answer counts below: answers mentioning the brand + answers mentioning each
     * competitor. The denominator of every share. Counts answers, not raw mentions (D9).
     */
    sumOfAnswerCounts: number;
    brand: { answers: number; share: number | null };
    competitors: { competitorId: string; name: string; answers: number; share: number | null }[];
  };
  topCitedDomains: DomainCount[];
  sentiment: SentimentBreakdown;
  byEngine: {
    engine: EngineId;
    analysed: number;
    mentionRate: number | null;
    averagePosition: number | null;
    citationRate: number | null;
  }[];
}

export interface MetricsDelta {
  /** Percentage-point style differences (current − previous), null when either side is null. */
  mentionRate: number | null;
  averagePosition: number | null;
  citationRate: number | null;
  shareOfVoice: number | null;
}

const round = (value: number, places: number) => {
  const f = 10 ** places;
  return Math.round(value * f) / f;
};
const ratio = (part: number, whole: number) => (whole > 0 ? round(part / whole, 4) : null);
const mean = (values: number[]) =>
  values.length > 0 ? round(values.reduce((a, b) => a + b, 0) / values.length, 2) : null;

function analysedOnly(rows: readonly MetricsAnswerRow[]) {
  return rows.filter(
    (r): r is MetricsAnswerRow & { extraction: MetricsExtraction } =>
      r.error === null && r.skipReason === null && r.extraction !== null,
  );
}

function coreRates(analysed: { extraction: MetricsExtraction }[]) {
  const mentioned = analysed.filter((r) => r.extraction.brandMentioned);
  return {
    mentionRate: ratio(mentioned.length, analysed.length),
    averagePosition: mean(
      mentioned
        .map((r) => r.extraction.brandPosition)
        .filter((p): p is number => typeof p === 'number'),
    ),
    citationRate: ratio(analysed.filter((r) => r.extraction.brandCited).length, analysed.length),
  };
}

export interface DomainOwner {
  owner: 'brand' | 'competitor';
  competitorId: string | null;
}

/**
 * Registrable domain → who owns it (brand or a tracked competitor). The brand wins if a domain
 * is listed for both. Shared by the metrics and the cited-sources service.
 */
export function domainOwners(subject: MetricsSubject): Map<string, DomainOwner> {
  const owners = new Map<string, DomainOwner>();
  for (const c of subject.competitors) {
    for (const d of c.domains) {
      const key = registrableDomain(d);
      if (key && !owners.has(key)) owners.set(key, { owner: 'competitor', competitorId: c.id });
    }
  }
  for (const d of subject.brandDomains) {
    const key = registrableDomain(d);
    if (key) owners.set(key, { owner: 'brand', competitorId: null });
  }
  return owners;
}

export function computeMetrics(
  rows: readonly MetricsAnswerRow[],
  subject: MetricsSubject,
  options: { topDomains?: number } = {},
): ScanMetrics {
  const analysed = analysedOnly(rows);
  const errored = rows.filter((r) => r.error !== null).length;
  const skipped = rows.filter((r) => r.error === null && r.skipReason !== null).length;

  // Share of voice: answers mentioning each entity.
  const brandAnswers = analysed.filter((r) => r.extraction.brandMentioned).length;
  const competitorAnswers = subject.competitors.map((c) => ({
    competitorId: c.id,
    name: c.name,
    answers: analysed.filter((r) =>
      r.extraction.competitorsMentioned.some((m) => m.competitorId === c.id),
    ).length,
  }));
  const sumOfAnswerCounts = brandAnswers + competitorAnswers.reduce((sum, c) => sum + c.answers, 0);

  // Cited domains: answers citing each domain, labelled with their owner when tracked.
  const owners = domainOwners(subject);
  const domainCounts = new Map<string, number>();
  for (const r of analysed) {
    for (const d of new Set(r.extraction.citedDomains)) {
      domainCounts.set(d, (domainCounts.get(d) ?? 0) + 1);
    }
  }
  const topCitedDomains = [...domainCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, options.topDomains ?? 10)
    .map(([domain, answers]) => ({
      domain,
      answers,
      owner: owners.get(domain)?.owner ?? null,
      competitorId: owners.get(domain)?.competitorId ?? null,
    }));

  const sentiment: SentimentBreakdown = {
    positive: 0,
    neutral: 0,
    negative: 0,
    not_mentioned: 0,
    not_scored: 0,
  };
  for (const r of analysed) sentiment[r.extraction.sentiment ?? 'not_scored'] += 1;

  const engines = [...new Set(rows.map((r) => r.engine))].sort();

  return {
    answers: {
      total: rows.length,
      analysed: analysed.length,
      errored,
      skipped,
      notExtracted: rows.length - analysed.length - errored - skipped,
      notSearched: analysed.filter((r) => !r.searched).length,
    },
    ...coreRates(analysed),
    shareOfVoice: {
      sumOfAnswerCounts,
      brand: { answers: brandAnswers, share: ratio(brandAnswers, sumOfAnswerCounts) },
      competitors: competitorAnswers.map((c) => ({
        ...c,
        share: ratio(c.answers, sumOfAnswerCounts),
      })),
    },
    topCitedDomains,
    sentiment,
    byEngine: engines.map((engine) => {
      const subset = analysed.filter((r) => r.engine === engine);
      return { engine, analysed: subset.length, ...coreRates(subset) };
    }),
  };
}

/** Change from `previous` to `current` (current − previous). */
export function diffMetrics(current: ScanMetrics, previous: ScanMetrics): MetricsDelta {
  const d = (a: number | null, b: number | null, places: number) =>
    a === null || b === null ? null : round(a - b, places);
  return {
    mentionRate: d(current.mentionRate, previous.mentionRate, 4),
    averagePosition: d(current.averagePosition, previous.averagePosition, 2),
    citationRate: d(current.citationRate, previous.citationRate, 4),
    shareOfVoice: d(current.shareOfVoice.brand.share, previous.shareOfVoice.brand.share, 4),
  };
}
