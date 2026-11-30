/**
 * Gemini adapter: generateContent with Grounding with Google Search.
 * Docs (read 2026-11-30): https://ai.google.dev/gemini-api/docs/google-search (generateContent tab)
 *
 * Request choices (see DECISIONS.md D25):
 *  - REST body tool spelling `{ "google_search": {} }`, as in the docs' REST example
 *  - auth via the `x-goog-api-key` header, as in the docs' curl example
 *  - no location: the docs document no country or region setting for grounding, so the brand's
 *    country cannot be applied for Gemini (the answer may be less local than the consumer app)
 *  - the question is sent as-is, with no system instruction
 */
import { requireModelPrice, type AdapterConfig } from '../adapter.js';
import { postJson } from '../http.js';
import { estimateQuestionsCostUsd } from '../pricing.js';
import type { AnswerEngine, AskOptions, RawAnswer } from '../types.js';
import { parseGeminiResponse } from './parse.js';

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export function geminiGenerateContentUrl(model: string): string {
  return `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`;
}

export function buildGeminiRequest(question: string, _opts: AskOptions) {
  return {
    contents: [{ role: 'user', parts: [{ text: question }] }],
    tools: [{ google_search: {} }],
  };
}

export function createGeminiEngine(config: AdapterConfig): AnswerEngine {
  const price = requireModelPrice('gemini', config.pricing, config.model);
  return {
    id: 'gemini',
    model: config.model,
    estimateCostUsd: (n) => estimateQuestionsCostUsd(config.pricing, price, n),
    async ask(question: string, opts: AskOptions): Promise<RawAnswer> {
      const body = await postJson({
        provider: 'gemini',
        url: geminiGenerateContentUrl(config.model),
        headers: { 'x-goog-api-key': config.apiKey },
        body: buildGeminiRequest(question, opts),
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        logger: config.logger,
        deps: config.httpDeps,
      });
      return parseGeminiResponse(body, config.model, config.pricing, price, config.logger);
    },
  };
}
