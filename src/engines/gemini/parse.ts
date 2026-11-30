/**
 * Parses a Gemini generateContent response with Grounding with Google Search into a RawAnswer.
 *
 * Shape per https://ai.google.dev/gemini-api/docs/google-search (generateContent variant) and
 * https://ai.google.dev/api/generate-content (read 2026-11-30; both now redirect to aistudio.google.com):
 *   candidates[0].content.parts[].text
 *   candidates[0].groundingMetadata.webSearchQueries[]
 *   candidates[0].groundingMetadata.groundingChunks[].web.{ uri, title }
 *   usageMetadata.{ promptTokenCount, candidatesTokenCount, thoughtsTokenCount,
 *                   toolUsePromptTokenCount, totalTokenCount }
 *
 * Grounding chunk URIs are vertexaisearch.cloud.google.com redirect links; the docs' example
 * titles are the source domain ("uefa.com"), so the title is kept as `citation.domain` when it
 * looks like a domain. Otherwise `domain` is null (unknown) and a warning is logged: the redirect
 * host is never counted as the source. Extraction uses `domain`, never the redirect host.
 */
import { z } from 'zod';
import type { Logger } from '../../logger.js';
import { looksLikeDomain } from '../adapter.js';
import { roundUsd, tokenCostUsd, type EnginePricing, type ModelPrice } from '../pricing.js';
import { dedupeCitations, EngineResponseError, type Citation, type RawAnswer } from '../types.js';

const partSchema = z.looseObject({ text: z.string().optional(), thought: z.boolean().optional() });

const candidateSchema = z.looseObject({
  content: z.looseObject({ parts: z.array(partSchema).default([]) }).optional(),
  finishReason: z.string().optional(),
  groundingMetadata: z
    .looseObject({
      webSearchQueries: z.array(z.string()).optional(),
      groundingChunks: z
        .array(
          z.looseObject({
            web: z
              .looseObject({ uri: z.string().optional(), title: z.string().optional() })
              .optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

export const geminiResponseSchema = z.looseObject({
  candidates: z.array(candidateSchema).default([]),
  usageMetadata: z
    .looseObject({
      promptTokenCount: z.number().optional(),
      candidatesTokenCount: z.number().optional(),
      thoughtsTokenCount: z.number().optional(),
      toolUsePromptTokenCount: z.number().optional(),
      totalTokenCount: z.number().optional(),
    })
    .optional(),
  modelVersion: z.string().optional(),
  promptFeedback: z.looseObject({ blockReason: z.string().optional() }).optional(),
});

export function parseGeminiResponse(
  body: unknown,
  requestedModel: string,
  pricing: EnginePricing,
  price: ModelPrice,
  logger?: Logger,
): RawAnswer {
  const parsed = geminiResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new EngineResponseError(
      'gemini',
      `unexpected response shape: ${z.prettifyError(parsed.error)}`,
    );
  }
  const res = parsed.data;
  if (res.promptFeedback?.blockReason) {
    throw new EngineResponseError('gemini', `prompt blocked: ${res.promptFeedback.blockReason}`);
  }
  const candidate = res.candidates[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((p) => !p.thought && p.text)
    .map((p) => p.text)
    .join('')
    .trim();
  if (!candidate || !text) {
    throw new EngineResponseError(
      'gemini',
      `no answer text (finishReason: ${candidate?.finishReason ?? 'no candidate'})`,
    );
  }

  const grounding = candidate.groundingMetadata;
  const citations: Citation[] = [];
  for (const chunk of grounding?.groundingChunks ?? []) {
    const uri = chunk.web?.uri;
    if (!uri) continue;
    const title = chunk.web?.title;
    if (looksLikeDomain(title)) {
      citations.push({ url: uri, title, domain: title.trim().toLowerCase() });
    } else {
      // The URI is a redirect, so its host is not the source. Keep the raw title and record
      // the domain as unknown (null) rather than guessing (D36).
      logger?.warn(
        { engine: 'gemini', title: title ?? null },
        'grounding source title is not a domain; source domain left unknown',
      );
      citations.push({ url: uri, title, domain: null });
    }
  }
  const searchQueries = grounding?.webSearchQueries ?? [];
  const searched = searchQueries.length > 0 || (grounding?.groundingChunks?.length ?? 0) > 0;

  const u = res.usageMetadata;
  // Input side: the prompt plus the tool-use prompt; output side: the answer plus thinking tokens.
  const inputTokens = (u?.promptTokenCount ?? 0) + (u?.toolUsePromptTokenCount ?? 0);
  const outputTokens = (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0);
  // Gemini 3+ bills per search query. The docs say webSearchQueries is "not a billing count",
  // so this is an approximation; the free monthly allowance is ignored (conservative).
  const searchCost = searchQueries.length * pricing.searchCallUsd;

  return {
    text,
    citations: dedupeCitations(citations),
    model: res.modelVersion ?? requestedModel,
    searchQueries: searchQueries.length > 0 ? searchQueries : undefined,
    searched,
    usage: u
      ? {
          inputTokens,
          outputTokens,
          totalTokens: u.totalTokenCount,
          extra: {
            promptTokens: u.promptTokenCount ?? 0,
            toolUsePromptTokens: u.toolUsePromptTokenCount ?? 0,
            thoughtsTokens: u.thoughtsTokenCount ?? 0,
            webSearchQueries: searchQueries.length,
          },
        }
      : undefined,
    costUsd: roundUsd(tokenCostUsd(price, inputTokens, outputTokens) + searchCost),
    rawResponse: body,
  };
}
