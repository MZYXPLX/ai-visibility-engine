/**
 * The contract every answer-engine adapter implements. Everything provider-specific (endpoint,
 * request body, response parsing, cost) stays inside the adapter's folder, so a fix after live
 * testing touches one adapter only.
 */
import type { EngineId } from '../config/env.js';
import type { Citation, TokenUsage } from '../db/schema.js';

export type { Citation, EngineId, TokenUsage };

export interface AskOptions {
  /** ISO 3166-1 alpha-2 country, sent as the search location where the provider supports it. */
  country: string;
  /** ISO 639-1 language. No provider documents a language setting, so adapters may ignore it. */
  language: string;
}

/** What one call to an answer engine produced. Stored as an `answers` row. */
export interface RawAnswer {
  /** The answer text exactly as returned. */
  text: string;
  /** Sources the answer cites, de-duplicated by URL, in order of first appearance. */
  citations: Citation[];
  /** Model that answered, as reported by the provider (falls back to the requested model). */
  model: string;
  /** Search queries the engine ran, when the provider reports them. */
  searchQueries?: string[] | undefined;
  /** True when the response shows a web search actually ran (not just that one was allowed). */
  searched: boolean;
  usage?: TokenUsage | undefined;
  /** Cost of this call in USD, computed from reported usage (or reported by the provider). */
  costUsd: number;
  /** The full provider response body, stored so parsing can be fixed and re-run later. */
  rawResponse: unknown;
}

export interface AnswerEngine {
  readonly id: EngineId;
  /** Model this engine will request. */
  readonly model: string;
  /**
   * Most calls this engine takes at once (set by the registry's limiter). The runner asks at most
   * this many per scan at a time, so its spend check runs right before each call. Default 1.
   */
  readonly concurrency?: number | undefined;
  /** Ask one question with web search on. Throws on failure (after the adapter's retries). */
  ask(question: string, opts: AskOptions): Promise<RawAnswer>;
  /** Estimated cost of asking `questionCount` questions, before any call is made. */
  estimateCostUsd(questionCount: number): number;
}

/**
 * Per-scan facts the mock engine uses to write plausible answers. Real adapters never receive
 * this: the registry only passes it to the mock factory, so brand names can't leak into prompts.
 */
export interface ScanContext {
  /** The brand's scan sequence number (1, 2, …), so consecutive mock scans can differ. */
  scanSeq: number;
  brand: { name: string; domains: string[] };
  competitors: { name: string; domains: string[] }[];
}

/** Thrown when a provider returns a response the adapter cannot use (no text, refusal, …). */
export class EngineResponseError extends Error {
  constructor(
    public readonly engine: EngineId,
    message: string,
  ) {
    super(`${engine}: ${message}`);
    this.name = 'EngineResponseError';
  }
}

/** Keeps the first citation for each URL, preserving order. */
export function dedupeCitations(citations: Citation[]): Citation[] {
  const seen = new Set<string>();
  const out: Citation[] = [];
  for (const c of citations) {
    if (!c.url || seen.has(c.url)) continue;
    seen.add(c.url);
    out.push(c);
  }
  return out;
}
