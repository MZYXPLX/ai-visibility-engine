/**
 * Parses an OpenAI Responses API response (with the web_search tool) into a RawAnswer.
 *
 * Shape per https://developers.openai.com/api/reference/resources/responses/methods/create and
 * https://developers.openai.com/api/docs/guides/tools-web-search (read 2026-11-30):
 *   output[]: { type: "web_search_call", action: { type: "search", query?, queries?, sources? } }
 *             { type: "message", content: [{ type: "output_text", text, annotations: [
 *                 { type: "url_citation", url, title, start_index, end_index } ] }
 *                 | { type: "refusal", refusal } ] }
 *   usage: { input_tokens, input_tokens_details.cached_tokens, output_tokens,
 *            output_tokens_details.reasoning_tokens, total_tokens }
 *   tool_usage.web_search.num_requests: billable searches (may be omitted)
 */
import { z } from 'zod';
import { roundUsd, tokenCostUsd, type EnginePricing, type ModelPrice } from '../pricing.js';
import { dedupeCitations, EngineResponseError, type Citation, type RawAnswer } from '../types.js';

const annotationSchema = z.looseObject({
  type: z.string(),
  url: z.string().optional(),
  title: z.string().optional(),
});

const contentPartSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  refusal: z.string().optional(),
  annotations: z.array(annotationSchema).optional(),
});

const outputItemSchema = z.looseObject({
  type: z.string(),
  status: z.string().optional(),
  content: z.array(contentPartSchema).optional(),
  action: z
    .looseObject({
      type: z.string().optional(),
      query: z.string().optional(),
      queries: z.array(z.string()).optional(),
    })
    .optional(),
});

export const openAIResponseSchema = z.looseObject({
  id: z.string().optional(),
  model: z.string().optional(),
  status: z.string().optional(),
  output: z.array(outputItemSchema).default([]),
  usage: z
    .looseObject({
      input_tokens: z.number(),
      output_tokens: z.number(),
      total_tokens: z.number().optional(),
      input_tokens_details: z.looseObject({ cached_tokens: z.number().optional() }).nullish(),
      output_tokens_details: z.looseObject({ reasoning_tokens: z.number().optional() }).nullish(),
    })
    .nullish(),
  tool_usage: z
    .looseObject({ web_search: z.looseObject({ num_requests: z.number() }).nullish() })
    .nullish(),
  error: z.looseObject({ message: z.string().optional() }).nullish(),
});

export function parseOpenAIResponse(
  body: unknown,
  requestedModel: string,
  pricing: EnginePricing,
  price: ModelPrice,
): RawAnswer {
  const parsed = openAIResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new EngineResponseError(
      'openai',
      `unexpected response shape: ${z.prettifyError(parsed.error)}`,
    );
  }
  const res = parsed.data;
  if (res.status === 'failed') {
    throw new EngineResponseError(
      'openai',
      `response failed: ${res.error?.message ?? 'no detail'}`,
    );
  }

  const texts: string[] = [];
  const citations: Citation[] = [];
  const searchQueries: string[] = [];
  let searchCalls = 0;
  let searchCallItems = 0;

  for (const item of res.output) {
    if (item.type === 'web_search_call') {
      searchCallItems += 1;
      if (!item.action || item.action.type === 'search') searchCalls += 1;
      if (item.action?.query) searchQueries.push(item.action.query);
      if (item.action?.queries) searchQueries.push(...item.action.queries);
    } else if (item.type === 'message') {
      for (const part of item.content ?? []) {
        if (part.type === 'refusal') {
          throw new EngineResponseError('openai', `model refused: ${part.refusal ?? ''}`.trim());
        }
        if (part.type !== 'output_text' || part.text === undefined) continue;
        texts.push(part.text);
        for (const a of part.annotations ?? []) {
          if (a.type === 'url_citation' && a.url) citations.push({ url: a.url, title: a.title });
        }
      }
    }
  }

  const text = texts.join('\n\n').trim();
  if (!text) {
    throw new EngineResponseError('openai', `no answer text (status: ${res.status ?? 'unknown'})`);
  }

  const inputTokens = res.usage?.input_tokens ?? 0;
  const outputTokens = res.usage?.output_tokens ?? 0;
  // Billable searches as reported; fall back to counting search actions when tool_usage is omitted.
  const billedSearches = res.tool_usage?.web_search?.num_requests ?? searchCalls;

  return {
    text,
    citations: dedupeCitations(citations),
    model: res.model ?? requestedModel,
    searchQueries: searchQueries.length > 0 ? [...new Set(searchQueries)] : undefined,
    // A web_search_call output item is the documented sign that a search ran.
    searched: searchCallItems > 0 || billedSearches > 0,
    usage: res.usage
      ? {
          inputTokens,
          outputTokens,
          totalTokens: res.usage.total_tokens,
          extra: {
            cachedTokens: res.usage.input_tokens_details?.cached_tokens ?? 0,
            reasoningTokens: res.usage.output_tokens_details?.reasoning_tokens ?? 0,
            webSearchRequests: billedSearches,
          },
        }
      : undefined,
    costUsd: roundUsd(
      tokenCostUsd(price, inputTokens, outputTokens) + billedSearches * pricing.searchCallUsd,
    ),
    rawResponse: body,
  };
}
