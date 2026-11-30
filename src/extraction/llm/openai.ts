/**
 * OpenAI judge: Responses API with Structured Outputs (`text.format` json_schema, strict).
 * Docs (read 2026-11-30): https://developers.openai.com/api/docs/guides/structured-outputs and
 * https://developers.openai.com/api/reference/resources/responses/methods/create
 * No tools: the judge reads the stored answer only. store: false, like the answer engine.
 * `reasoning.effort` comes from EXTRACTOR_REASONING_EFFORT (default "none", documented for the
 * default model gpt-6-luna at https://developers.openai.com/api/docs/models/gpt-6-luna).
 */
import { requireModelPrice, type AdapterConfig } from '../../engines/adapter.js';
import { postJson } from '../../engines/http.js';
import { OPENAI_RESPONSES_URL } from '../../engines/openai/index.js';
import { openAIResponseSchema } from '../../engines/openai/parse.js';
import { roundUsd, tokenCostUsd, type PricingFile } from '../../engines/pricing.js';
import { buildJudgePrompt } from './prompt.js';
import { parseVerdict, JudgeError } from './verdict.js';
import { JUDGE_JSON_SCHEMA, type Judge, type JudgeInput, type JudgeResult } from './types.js';

export function buildOpenAIJudgeRequest(
  model: string,
  input: JudgeInput,
  reasoningEffort?: string,
) {
  return {
    model,
    input: buildJudgePrompt(input),
    ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
    text: {
      format: {
        type: 'json_schema',
        name: 'answer_judgement',
        schema: JUDGE_JSON_SCHEMA,
        strict: true,
      },
    },
    store: false,
  };
}

export function createOpenAIJudge(
  config: Omit<AdapterConfig, 'pricing'> & {
    pricing: PricingFile;
    reasoningEffort?: string | undefined;
  },
): Judge {
  const price = requireModelPrice('openai', config.pricing.engines.openai, config.model);
  const est = config.pricing.extraction.estimate;
  return {
    provider: 'openai',
    model: config.model,
    estimateCostUsd: (n) =>
      n * tokenCostUsd(price, est.inputTokensPerAnswer, est.outputTokensPerAnswer),
    async judge(input): Promise<JudgeResult> {
      const body = await postJson({
        provider: 'openai',
        url: OPENAI_RESPONSES_URL,
        headers: { authorization: `Bearer ${config.apiKey}` },
        body: buildOpenAIJudgeRequest(config.model, input, config.reasoningEffort),
        timeoutMs: config.timeoutMs,
        maxRetries: config.maxRetries,
        logger: config.logger,
        deps: config.httpDeps,
      });
      const parsed = openAIResponseSchema.safeParse(body);
      if (!parsed.success) throw new JudgeError('openai', 'unexpected response shape');
      const res = parsed.data;
      const texts: string[] = [];
      for (const item of res.output) {
        if (item.type !== 'message') continue;
        for (const part of item.content ?? []) {
          if (part.type === 'refusal') throw new JudgeError('openai', 'model refused');
          if (part.type === 'output_text' && part.text) texts.push(part.text);
        }
      }
      const costUsd = roundUsd(
        tokenCostUsd(price, res.usage?.input_tokens ?? 0, res.usage?.output_tokens ?? 0),
      );
      return { verdict: parseVerdict('openai', texts.join('')), costUsd };
    },
  };
}
