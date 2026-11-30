/**
 * Extraction: turns one stored answer into the facts the metrics read.
 *
 *   1. Deterministic detection (detect.ts) decides mentioned, cited and cited domains.
 *      It is the source of truth and is never overridden.
 *   2. The judge (llm/), when configured, orders the detected entities and scores the tone
 *      toward the brand. Where it disagrees with detection about whether the brand is
 *      mentioned, detection wins and the disagreement is logged.
 *   3. Without a judge (or if the judge call fails), position = order of first occurrence and
 *      sentiment is null ("not scored") for a mentioned brand (DECISIONS.md D8, D16).
 *
 * Position is the rank among tracked entities (brand + competitors) in every mode (D8).
 *
 * `extractorVersion` records which layer produced order and sentiment, e.g.
 * "1+deterministic", "1+mock" or "1+openai:gpt-6-luna". Bump EXTRACTOR_SCHEMA_VERSION when the
 * rules change, so re-running extraction on stored answers creates new rows beside the old ones.
 */
import type { Citation, CompetitorMention, Extraction } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { BRAND_KEY, detect, ranksOf, type EntityTerms } from './detect.js';
import type { Judge, JudgeVerdict } from './llm/types.js';

export const EXTRACTOR_SCHEMA_VERSION = 1;

export type Sentiment = NonNullable<Extraction['sentiment']>;

export interface ExtractionInput {
  /** Only used in log lines. */
  answerId?: string | undefined;
  answerText: string;
  citations: readonly Citation[];
  brand: EntityTerms;
  competitors: readonly (EntityTerms & { id: string })[];
}

export interface Disagreement {
  kind: 'brand_mentioned' | 'sentiment' | 'order';
  detail: string;
}

/** One extraction, ready to insert as an `extractions` row (plus disagreements, not stored). */
export interface ExtractionOutcome {
  brandMentioned: boolean;
  brandPosition: number | null;
  brandCited: boolean;
  sentiment: Sentiment | null;
  competitorsMentioned: CompetitorMention[];
  citedDomains: string[];
  extractorVersion: string;
  costUsd: number;
  disagreements: Disagreement[];
}

export interface Extractor {
  /** Judge in use, or null for deterministic only. */
  readonly judge: Judge | null;
  extract(input: ExtractionInput): Promise<ExtractionOutcome>;
  /** Estimated extraction cost for `answerCount` answers (counts toward MAX_SCAN_COST_USD). */
  estimateCostUsd(answerCount: number): number;
}

export const DETERMINISTIC_VERSION = `${EXTRACTOR_SCHEMA_VERSION}+deterministic`;

export function judgeVersion(judge: Judge): string {
  return judge.provider === 'mock'
    ? `${EXTRACTOR_SCHEMA_VERSION}+mock`
    : `${EXTRACTOR_SCHEMA_VERSION}+${judge.provider}:${judge.model}`;
}

export function createExtractor(options: {
  judge: Judge | null;
  logger?: Logger | undefined;
}): Extractor {
  const { judge, logger } = options;
  return {
    judge,
    estimateCostUsd: (n) => (judge ? judge.estimateCostUsd(n) : 0),
    async extract(input) {
      const detection = detect({
        text: input.answerText,
        citations: input.citations,
        brand: input.brand,
        competitors: input.competitors,
      });
      const detectedOrder = detection.mentioned.map((m) => m.key);

      let order = detectedOrder;
      let sentiment: Sentiment | null = detection.brandMentioned ? null : 'not_mentioned';
      let extractorVersion = DETERMINISTIC_VERSION;
      let costUsd = 0;
      const disagreements: Disagreement[] = [];

      if (judge) {
        const labels = detectedOrder.map((key, i) => ({
          key,
          label: `E${i + 1}`,
          name:
            key === BRAND_KEY
              ? input.brand.name
              : (input.competitors.find((c) => c.id === key)?.name ?? key),
        }));
        try {
          const result = await judge.judge({
            answerText: input.answerText,
            brand: { name: input.brand.name, aliases: input.brand.aliases },
            entities: labels.map(({ label, name }) => ({ label, name })),
          });
          const merged = mergeVerdict(
            result.verdict,
            detection.brandMentioned,
            detectedOrder,
            new Map(labels.map((l) => [l.label, l.key])),
          );
          order = merged.order;
          sentiment = merged.sentiment;
          disagreements.push(...merged.disagreements);
          extractorVersion = judgeVersion(judge);
          costUsd = result.costUsd;
        } catch (err) {
          logger?.warn(
            { answerId: input.answerId, err: err instanceof Error ? err.message : String(err) },
            'LLM extraction failed; using deterministic order and leaving sentiment unscored',
          );
        }
      }

      for (const d of disagreements) {
        logger?.warn(
          { answerId: input.answerId, kind: d.kind, detail: d.detail },
          'extraction disagreement: deterministic result kept',
        );
      }

      const ranks = ranksOf(order);
      return {
        brandMentioned: detection.brandMentioned,
        brandPosition: ranks.get(BRAND_KEY) ?? null,
        brandCited: detection.brandCited,
        sentiment,
        competitorsMentioned: order
          .filter((key) => key !== BRAND_KEY)
          .map((key) => ({ competitorId: key, position: ranks.get(key) ?? 0 })),
        citedDomains: detection.citedDomains,
        extractorVersion,
        costUsd,
        disagreements,
      };
    },
  };
}

/**
 * Combines the judge's verdict with detection. Detection decides what is mentioned; the judge
 * only reorders detected entities and scores tone for a mentioned brand.
 */
export function mergeVerdict(
  verdict: JudgeVerdict,
  brandMentioned: boolean,
  detectedOrder: readonly string[],
  labelToKey: ReadonlyMap<string, string>,
): { order: string[]; sentiment: Sentiment | null; disagreements: Disagreement[] } {
  const disagreements: Disagreement[] = [];

  if (verdict.brandMentioned !== brandMentioned) {
    disagreements.push({
      kind: 'brand_mentioned',
      detail: `detection=${brandMentioned} judge=${verdict.brandMentioned}`,
    });
  }

  let sentiment: Sentiment | null;
  if (!brandMentioned) {
    sentiment = 'not_mentioned';
  } else if (verdict.brandSentiment === 'not_mentioned') {
    // The judge did not score a brand that detection found: leave it unscored, never guess.
    sentiment = null;
    disagreements.push({ kind: 'sentiment', detail: 'judge returned not_mentioned' });
  } else {
    sentiment = verdict.brandSentiment;
  }

  const order: string[] = [];
  const unknown: string[] = [];
  for (const label of verdict.recommendationOrder) {
    const key = labelToKey.get(label.trim());
    if (!key) unknown.push(label);
    else if (!order.includes(key)) order.push(key);
  }
  const missing = detectedOrder.filter((key) => !order.includes(key));
  order.push(...missing);
  if (unknown.length > 0 || missing.length > 0) {
    disagreements.push({
      kind: 'order',
      detail: `unknown labels: [${unknown.join(', ')}]; detected but not ordered (appended): [${missing.join(', ')}]`,
    });
  }

  return { order, sentiment, disagreements };
}
