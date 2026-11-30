/**
 * Gemini judge: generateContent with JSON output.
 * Docs (read 2026-11-30): https://ai.google.dev/api/generate-content (GenerationConfig:
 * `responseMimeType: "application/json"` and `responseJsonSchema`). The structured-output guide
 * now shows only the newer Interactions API, so this request shape is built from the
 * generateContent reference fields and is to be confirmed with a live call (DECISIONS.md D42).
 * The reply is always validated with zod; anything unusable falls back to deterministic.
 * No tools and no thinking settings: neither is needed, and thinking options for Flash-Lite
 * models are not documented in the pages read.
 */
import { requireModelPrice, type AdapterConfig } from '../../engines/adapter.js';
import { geminiGenerateContentUrl } from '../../engines/gemini/index.js';
import { geminiResponseSchema } from '../../engines/gemini/parse.js';
import { postJson } from '../../engines/http.js';
import { roundUsd, tokenCostUsd, type PricingFile } from '../../engines/pricing.js';
import { buildJudgePrompt } from './prompt.js';
import { geminiJudgeSchema, type Judge, type JudgeInput, type JudgeResult } from './types.js';
import { JudgeError, parseVerdict } from './verdict.js';

export function buildGeminiJudgeRequest(input: JudgeInput) {
  return {
    contents: [{ role: 'user', parts: [{ text: buildJudgePrompt(input) }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: geminiJudgeSchema(),
    },
  };
}

export function createGeminiJudge(
  config: Omit<AdapterConfig, 'pricing'> & { pricing: PricingFile },
): Judge {
  const price = requireModelPrice('gemini', config.pricing.engines.gemini, config.model);
  const est = config.pricing.extraction.estimate;
  return {
    provider: 'gemini',
    model: config.model,
    estimateCostUsd: (n) =>
      n * tokenCostUsd(price, est.inputTokensPerAnswer, est.outputTokensPerAnswer),
    async judge(input): Promise<JudgeResult> {
      const body = await postJson({
        provider: 'gemini',
        url: geminiGenerateContentUrl(config.model),
        headers: { 'x-goog-api-key': config.apiKey },
        body: buildGeminiJudgeRequest(input),
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        logger: config.logger,
        deps: config.httpDeps,
      });
      const parsed = geminiResponseSchema.safeParse(body);
      if (!parsed.success) throw new JudgeError('gemini', 'unexpected response shape');
      const res = parsed.data;
      if (res.promptFeedback?.blockReason) {
        throw new JudgeError('gemini', `prompt blocked: ${res.promptFeedback.blockReason}`);
      }
      const text = (res.candidates[0]?.content?.parts ?? [])
        .filter((p) => !p.thought && p.text)
        .map((p) => p.text)
        .join('');
      const u = res.usageMetadata;
      const costUsd = roundUsd(
        tokenCostUsd(
          price,
          u?.promptTokenCount ?? 0,
          (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
        ),
      );
      return { verdict: parseVerdict('gemini', text), costUsd };
    },
  };
}
