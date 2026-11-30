/**
 * OpenAI adapter: Responses API with the `web_search` tool.
 * Docs (read 2026-11-30): https://developers.openai.com/api/docs/guides/tools-web-search
 *
 * Request choices (see DECISIONS.md D24):
 *  - tool `{ type: "web_search" }` (the guide's choice for new integrations, not web_search_preview)
 *  - `user_location: { type: "approximate", country }`: without it the docs say location defaults to the US
 *  - tool_choice from OPENAI_SEARCH_MODE: "auto" (default; the model decides whether to search,
 *    like the consumer app) or "required" (every question searches). D34.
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

/** `auto`: the model decides whether to search. `required`: it must call a tool (here, web_search). */
export type OpenAISearchMode = 'auto' | 'required';

export function buildOpenAIRequest(
  model: string,
  question: string,
  opts: AskOptions,
  searchMode: OpenAISearchMode = 'auto',
) {
  return {
    model,
    input: question,
    tools: [{ type: 'web_search', user_location: { type: 'approximate', country: opts.country } }],
    // Documented values: "none" | "auto" | "required". With web_search as the only tool,
    // "required" forces a search (web search guide: use "required" "when search must run").
    tool_choice: searchMode,
    store: false,
  };
}

export interface OpenAIAdapterConfig extends AdapterConfig {
  searchMode?: OpenAISearchMode | undefined;
}

export function createOpenAIEngine(config: OpenAIAdapterConfig): AnswerEngine {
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
        body: buildOpenAIRequest(config.model, question, opts, config.searchMode),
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
