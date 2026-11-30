/**
 * OpenAI adapter: Responses API with the `web_search` tool.
 * Docs (read 2026-11-30): https://developers.openai.com/api/docs/guides/tools-web-search
 *
 * Request choices (see DECISIONS.md D24):
 *  - tool `{ type: "web_search" }` (the guide's choice for new integrations, not web_search_preview)
 *  - `user_location: { type: "approximate", country }`: without it the docs say location defaults to the US
 *  - tool_choice left at "auto": the model decides whether to search, like the consumer app
 *  - store: false, so OpenAI does not keep the response for later retrieval
 *  - the question is sent as-is, with no system prompt, to stay close to what a buyer would type
 */
import { requireModelPrice, type AdapterConfig } from '../adapter.js';
import { errorCodeOf, postJson } from '../http.js';
import { estimateQuestionsCostUsd } from '../pricing.js';
import type { AnswerEngine, AskOptions, RawAnswer } from '../types.js';
import { parseOpenAIResponse } from './parse.js';

export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

/**
 * 429s that retrying cannot fix: billing, spend or quota limits
 * (https://developers.openai.com/api/docs/guides/error-codes).
 */
const FINAL_429_CODES = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
]);

export function buildOpenAIRequest(model: string, question: string, opts: AskOptions) {
  return {
    model,
    input: question,
    tools: [{ type: 'web_search', user_location: { type: 'approximate', country: opts.country } }],
    store: false,
  };
}

export function createOpenAIEngine(config: AdapterConfig): AnswerEngine {
  const price = requireModelPrice('openai', config.pricing, config.model);
  return {
    id: 'openai',
    model: config.model,
    estimateCostUsd: (n) => estimateQuestionsCostUsd(config.pricing, price, n),
    async ask(question: string, opts: AskOptions): Promise<RawAnswer> {
      const body = await postJson({
        provider: 'openai',
        url: OPENAI_RESPONSES_URL,
        headers: { authorization: `Bearer ${config.apiKey}` },
        body: buildOpenAIRequest(config.model, question, opts),
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        isFinal: (status, errBody) =>
          status === 429 && FINAL_429_CODES.has(errorCodeOf(errBody) ?? ''),
        logger: config.logger,
        deps: config.httpDeps,
      });
      return parseOpenAIResponse(body, config.model, config.pricing, price);
    },
  };
}
