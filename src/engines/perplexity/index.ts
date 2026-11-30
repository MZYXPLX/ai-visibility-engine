/**
 * Perplexity adapter: Agent API (POST /v1/agent) with the `web_search` tool.
 * Docs (read 2026-11-30): https://docs.perplexity.ai/docs/agent-api/quickstart.md
 *
 * Why not Sonar Chat Completions: the docs state "Sonar Chat Completions support ended on
 * September 27, 2026" and recommend the Agent API for all new projects (DECISIONS.md D26).
 *
 * Request choices:
 *  - explicit `tools: [{ type: "web_search", user_location: { country } }]`: per the docs, a
 *    request with only model and input answers from the model's own knowledge with no citations
 *  - user_location sits on the tool object, beside (not inside) `filters`, as documented
 *  - the question is sent as-is, with no instructions
 */
import { requireModelPrice, type AdapterConfig } from '../adapter.js';
import { postJson } from '../http.js';
import { estimateQuestionsCostUsd } from '../pricing.js';
import type { AnswerEngine, AskOptions, RawAnswer } from '../types.js';
import { parsePerplexityResponse } from './parse.js';

export const PERPLEXITY_AGENT_URL = 'https://api.perplexity.ai/v1/agent';

export function buildPerplexityRequest(model: string, question: string, opts: AskOptions) {
  return {
    model,
    input: question,
    tools: [{ type: 'web_search', user_location: { country: opts.country } }],
  };
}

export function createPerplexityEngine(config: AdapterConfig): AnswerEngine {
  const price = requireModelPrice('perplexity', config.pricing, config.model);
  return {
    id: 'perplexity',
    model: config.model,
    estimateCostUsd: (n) => estimateQuestionsCostUsd(config.pricing, price, n),
    async ask(question: string, opts: AskOptions): Promise<RawAnswer> {
      const body = await postJson({
        provider: 'perplexity',
        url: PERPLEXITY_AGENT_URL,
        headers: { authorization: `Bearer ${config.apiKey}` },
        body: buildPerplexityRequest(config.model, question, opts),
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        logger: config.logger,
        deps: config.httpDeps,
      });
      return parsePerplexityResponse(body, config.model, config.pricing, price);
    },
  };
}
