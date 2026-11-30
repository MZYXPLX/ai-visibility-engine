/**
 * Database schema (Drizzle ORM, PostgreSQL). This file is the source of truth for the tables;
 * `npm run db:generate` turns changes here into a committed SQL migration under drizzle/.
 *
 * Shape of the data:
 *   brand ─┬─ competitors
 *          ├─ questions            (never hard-deleted; wording immutable, see services/questions)
 *          └─ scans ── answers ── extractions
 *   jobs                           (database-backed queue, see src/queue)
 *
 * Column names are written out in snake_case explicitly so the SQL is easy to read by hand.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------------------------

/** Answer engines. Adding a provider means adding a value here (plus a migration) and an adapter. */
export const engineIdEnum = pgEnum('engine_id', ['openai', 'gemini', 'perplexity', 'mock']);

/**
 * queued → running → completed | partial | failed.
 * partial = at least one answer succeeded and at least one failed or was skipped;
 * failed = no answer succeeded. `scans.stop_reason` says when the scan stopped at the cost cap.
 */
export const scanStatusEnum = pgEnum('scan_status', [
  'queued',
  'running',
  'completed',
  'partial',
  'failed',
]);

export const triggeredByEnum = pgEnum('triggered_by', ['api', 'mcp']);

/** Tone toward the brand. NULL in the column means "not scored" (no LLM extractor configured). */
export const sentimentEnum = pgEnum('sentiment', [
  'positive',
  'neutral',
  'negative',
  'not_mentioned',
]);

/**
 * Why an answer row holds no answer although the call did not fail: the runner chose not to make
 * the call. `cost_cap` = the scan's actual spend reached MAX_SCAN_COST_USD first (D53).
 */
export const answerSkipReasonEnum = pgEnum('answer_skip_reason', ['cost_cap']);

/** Why a scan stopped before asking everything. NULL = it asked every pair. */
export const scanStopReasonEnum = pgEnum('scan_stop_reason', ['cost_cap']);

export const jobStatusEnum = pgEnum('job_status', ['queued', 'running', 'done', 'failed']);

// ---------------------------------------------------------------------------------------------
// JSON column shapes
// ---------------------------------------------------------------------------------------------

export interface Citation {
  url: string;
  title?: string | undefined;
  /**
   * Source domain, set by an adapter when `url` is a provider redirect rather than the source
   * itself (Gemini grounding returns vertexaisearch.cloud.google.com redirect links whose title
   * is the source domain). Extraction uses it instead of the URL's host.
   *   undefined = not set; extraction reads the domain from `url`.
   *   null      = the adapter could not tell the source domain (the URL is a redirect and the
   *               title is not a domain); extraction counts no domain for this citation.
   */
  domain?: string | null | undefined;
}

/**
 * Another name a brand or competitor is known by. Matching is case-insensitive unless
 * `caseSensitive` is true (useful for a short alias that is also an everyday word, e.g. "Vivid"
 * should match "Vivid" but not "vivid colours"). Prefer specific multi-word aliases.
 */
export interface Alias {
  value: string;
  caseSensitive?: boolean | undefined;
}

export interface CompetitorMention {
  competitorId: string;
  /** Rank among tracked entities (brand + competitors); 1 = first named. */
  position: number;
}

/** Token usage as reported by the provider, normalised. Fields are absent when not reported. */
export interface TokenUsage {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  totalTokens?: number | undefined;
  /** Provider-specific counters (e.g. search calls), kept verbatim for cost audits. */
  extra?: Record<string, number> | undefined;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
/** USD amounts: exact decimal in the database, plain number in TypeScript. */
const usd = (name: string) => numeric(name, { precision: 12, scale: 6, mode: 'number' });
const textArray = (name: string) =>
  text(name)
    .array()
    .notNull()
    .default(sql`'{}'::text[]`);

const aliasList = () => jsonb('aliases').$type<Alias[]>().notNull().default([]);

// ---------------------------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------------------------

export const brands = pgTable(
  'brands',
  {
    id: id(),
    name: text('name').notNull(),
    /** Other names the brand is known by, matched in answer text. See Alias. */
    aliases: aliasList(),
    /** Registrable domains owned by the brand (e.g. "vividads.com.au"), lower-case. */
    domains: textArray('domains'),
    /** ISO 3166-1 alpha-2 country, used as the search location where a provider supports it. */
    country: text('country').notNull().default('AU'),
    /** ISO 639-1 language code. */
    language: text('language').notNull().default('en'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('brands_name_unique').on(sql`lower(${t.name})`)],
);

export const competitors = pgTable(
  'competitors',
  {
    id: id(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id),
    name: text('name').notNull(),
    aliases: aliasList(),
    domains: textArray('domains'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('competitors_brand_name_unique').on(t.brandId, sql`lower(${t.name})`)],
);

export const questions = pgTable(
  'questions',
  {
    id: id(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id),
    /** Immutable once created. A wording change = deactivate this row and create a new one. */
    text: text('text').notNull(),
    category: text('category').notNull().default('general'),
    tags: textArray('tags'),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  },
  (t) => [
    index('questions_brand_active_idx').on(t.brandId, t.active),
    // The same wording cannot be active twice for one brand (case-insensitive).
    uniqueIndex('questions_brand_active_text_unique')
      .on(t.brandId, sql`lower(${t.text})`)
      .where(sql`${t.active}`),
  ],
);

export const scans = pgTable(
  'scans',
  {
    id: id(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id),
    /** 1, 2, 3… per brand. Orders scans for "change vs previous" and seeds the mock engine. */
    seq: integer('seq').notNull(),
    status: scanStatusEnum('status').notNull().default('queued'),
    engines: engineIdEnum('engines').array().notNull(),
    /** Snapshot of the questions this scan asks, so later edits never change what was asked. */
    questionIds: uuid('question_ids').array().notNull(),
    questionCount: integer('question_count').notNull(),
    /** Estimate covers answer-engine calls plus extraction calls. */
    estimatedCostUsd: usd('estimated_cost_usd').notNull(),
    /** Sum of answers.cost_usd + extractions.cost_usd once the scan finishes. */
    actualCostUsd: usd('actual_cost_usd'),
    triggeredBy: triggeredByEnum('triggered_by').notNull(),
    /** Set when the whole scan failed for a reason not tied to one answer. */
    error: text('error'),
    /** Set when the scan stopped before asking every pair (`cost_cap`: spend reached the cap). */
    stopReason: scanStopReasonEnum('stop_reason'),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('scans_brand_seq_unique').on(t.brandId, t.seq),
    index('scans_brand_created_idx').on(t.brandId, t.createdAt),
  ],
);

export const answers = pgTable(
  'answers',
  {
    id: id(),
    scanId: uuid('scan_id')
      .notNull()
      .references(() => scans.id),
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id),
    engine: engineIdEnum('engine').notNull(),
    /** Model actually used, as reported by the provider (falls back to the configured name). */
    model: text('model').notNull(),
    /** 0 in the MVP. Repeated samples per question (later) use 1, 2, … */
    sampleIndex: integer('sample_index').notNull().default(0),
    /** The answer text exactly as returned. NULL when the call failed or was skipped. */
    rawText: text('raw_text'),
    citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
    /** Search queries the engine ran, when the provider reports them. */
    searchQueries: jsonb('search_queries').$type<string[]>(),
    /**
     * Whether the engine actually ran a web search for this answer (from the response, not the
     * request). False for failed calls. With OPENAI_SEARCH_MODE=auto the model may skip it.
     */
    searched: boolean('searched').notNull().default(false),
    /**
     * Full provider response body. Lets an adapter's parsing be fixed and re-run after live
     * testing without paying for the call again.
     */
    rawResponse: jsonb('raw_response'),
    usage: jsonb('usage').$type<TokenUsage>(),
    latencyMs: integer('latency_ms'),
    costUsd: usd('cost_usd').notNull().default(0),
    /** Error message when the call failed after retries. The scan then ends as `partial`. */
    error: text('error'),
    /**
     * Set when the call was deliberately not made (not an error): `cost_cap` = the scan's spend
     * had reached MAX_SCAN_COST_USD. Skipped answers are excluded from metric denominators.
     */
    skipReason: answerSkipReasonEnum('skip_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    // Makes the scan runner idempotent: a resumed scan skips answers that already exist.
    uniqueIndex('answers_scan_question_engine_sample_unique').on(
      t.scanId,
      t.questionId,
      t.engine,
      t.sampleIndex,
    ),
    index('answers_question_idx').on(t.questionId),
  ],
);

export const extractions = pgTable(
  'extractions',
  {
    id: id(),
    answerId: uuid('answer_id')
      .notNull()
      .references(() => answers.id),
    /** Deterministic: brand name, alias or domain found in the answer text. */
    brandMentioned: boolean('brand_mentioned').notNull(),
    /** Rank among tracked entities (brand + competitors); 1 = first named. NULL if absent. */
    brandPosition: integer('brand_position'),
    /** Deterministic: a brand domain is among the cited domains. */
    brandCited: boolean('brand_cited').notNull(),
    /** NULL = not scored (deterministic-only extractor). */
    sentiment: sentimentEnum('sentiment'),
    competitorsMentioned: jsonb('competitors_mentioned')
      .$type<CompetitorMention[]>()
      .notNull()
      .default([]),
    /** Registrable domains of the citations, de-duplicated, in citation order. */
    citedDomains: textArray('cited_domains'),
    /** e.g. "1+openai" or "1+deterministic": schema version + which layer produced order/sentiment. */
    extractorVersion: text('extractor_version').notNull(),
    /** Cost of the LLM extraction call, 0 when deterministic only. */
    costUsd: usd('cost_usd').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('extractions_answer_version_unique').on(t.answerId, t.extractorVersion)],
);

/**
 * Database-backed job queue. Workers claim rows with SELECT … FOR UPDATE SKIP LOCKED, so several
 * processes can share one database safely. See src/queue.
 */
export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    /** e.g. "scan.run". */
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: jobStatusEnum('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    /** Not claimed before this time (used for retry backoff). */
    runAt: timestamp('run_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set while a worker holds the job; a stale lock is re-claimed after the lease expires. */
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('jobs_claim_idx').on(t.status, t.runAt)],
);

export type Brand = typeof brands.$inferSelect;
export type NewBrand = typeof brands.$inferInsert;
export type Competitor = typeof competitors.$inferSelect;
export type Question = typeof questions.$inferSelect;
export type Scan = typeof scans.$inferSelect;
export type Answer = typeof answers.$inferSelect;
export type Extraction = typeof extractions.$inferSelect;
export type Job = typeof jobs.$inferSelect;
