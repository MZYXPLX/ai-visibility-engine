/**
 * Parses a Perplexity Agent API response (POST /v1/agent with the web_search tool) into a RawAnswer.
 *
 * Shape per https://docs.perplexity.ai/docs/agent-api/quickstart.md,
 * https://docs.perplexity.ai/docs/agent-api/tools/web-search.md and
 * https://docs.perplexity.ai/api-reference/agent-post.md (read 2026-11-30):
 *   output[]: { type: "search_results", queries: [...], results: [{ id, url, title, snippet, date, ... }] }
 *             { type: "message", content: [{ type: "output_text", text, annotations: [] }] }
 *   usage: { input_tokens, output_tokens, total_tokens,
 *            tool_calls_details: { search_web: { invocation } },
 *            cost: { currency, input_cost, output_cost, total_cost, tool_calls_cost, ... } }
 *
 * Citations: the Agent API has no top-level citations array. Annotations with a URL are used
 * when present; otherwise the search results the answer was grounded on are the citations
 * (these are the sources Perplexity shows its users).
 */
import { z } from 'zod';
import { roundUsd, tokenCostUsd, type EnginePricing, type ModelPrice } from '../pricing.js';
import { dedupeCitations, EngineResponseError, type Citation, type RawAnswer } from '../types.js';

const annotationSchema = z.looseObject({
  type: z.string().optional(),
  url: z.string().optional(),
  title: z.string().optional(),
});

const outputItemSchema = z.looseObject({
  type: z.string(),
  queries: z.array(z.string()).optional(),
  results: z
    .array(z.looseObject({ url: z.string().optional(), title: z.string().optional() }))
    .optional(),
  content: z
    .array(
      z.looseObject({
        type: z.string(),
        text: z.string().optional(),
        annotations: z.array(annotationSchema).optional(),
      }),
    )
    .optional(),
});

export const perplexityResponseSchema = z.looseObject({
  id: z.string().optional(),
  model: z.string().optional(),
  status: z.string().optional(),
  output: z.array(outputItemSchema).default([]),
  error: z.unknown().optional(),
  usage: z
    .looseObject({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      total_tokens: z.number().optional(),
      tool_calls_details: z
        .record(z.string(), z.looseObject({ invocation: z.number().optional() }))
        .nullish(),
      cost: z.looseObject({ total_cost: z.number().nullish() }).nullish(),
    })
    .nullish(),
});

export function parsePerplexityResponse(
  body: unknown,
  requestedModel: string,
  pricing: EnginePricing,
  price: ModelPrice,
): RawAnswer {
  const parsed = perplexityResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new EngineResponseError(
      'perplexity',
      `unexpected response shape: ${z.prettifyError(parsed.error)}`,
    );
  }
  const res = parsed.data;
  if (res.status === 'failed') {
    throw new EngineResponseError(
      'perplexity',
      `response failed: ${JSON.stringify(res.error ?? null)}`,
    );
  }

  const texts: string[] = [];
  const annotated: Citation[] = [];
  const searched: Citation[] = [];
  const searchQueries: string[] = [];
  let sawSearchResults = false;

  for (const item of res.output) {
    if (item.type === 'search_results') {
      sawSearchResults = true;
      searchQueries.push(...(item.queries ?? []));
      for (const r of item.results ?? []) if (r.url) searched.push({ url: r.url, title: r.title });
    } else if (item.type === 'message') {
      for (const part of item.content ?? []) {
        if (part.type !== 'output_text' || part.text === undefined) continue;
        texts.push(part.text);
        for (const a of part.annotations ?? [])
          if (a.url) annotated.push({ url: a.url, title: a.title });
      }
    }
  }

  const text = texts.join('\n\n').trim();
  if (!text) {
    throw new EngineResponseError(
      'perplexity',
      `no answer text (status: ${res.status ?? 'unknown'})`,
    );
  }

  const inputTokens = res.usage?.input_tokens ?? 0;
  const outputTokens = res.usage?.output_tokens ?? 0;
  const searchInvocations = res.usage?.tool_calls_details?.search_web?.invocation ?? 0;
  // The response reports its own cost estimate; compute it from usage only when it is missing.
  const reportedCost = res.usage?.cost?.total_cost;
  const costUsd =
    typeof reportedCost === 'number'
      ? reportedCost
      : tokenCostUsd(price, inputTokens, outputTokens) + searchInvocations * pricing.searchCallUsd;

  return {
    text,
    citations: dedupeCitations(annotated.length > 0 ? annotated : searched),
    model: res.model ?? requestedModel,
    searchQueries: searchQueries.length > 0 ? [...new Set(searchQueries)] : undefined,
    searched: sawSearchResults || searchInvocations > 0,
    usage: res.usage
      ? {
          inputTokens,
          outputTokens,
          totalTokens: res.usage.total_tokens,
          extra: { searchWebInvocations: searchInvocations },
        }
      : undefined,
    costUsd: roundUsd(costUsd),
    rawResponse: body,
  };
}
