/**
 * LLM judges against stubbed HTTP. Response bodies follow the documented shapes: an OpenAI
 * Responses API message whose output_text is the JSON, and a Gemini candidate whose text part
 * is the JSON. No network.
 */
import { describe, expect, it } from 'vitest';
import { OPENAI_RESPONSES_URL } from '../../src/engines/openai/index.js';
import { createGeminiJudge } from '../../src/extraction/llm/gemini.js';
import { createOpenAIJudge } from '../../src/extraction/llm/openai.js';
import type { JudgeInput } from '../../src/extraction/llm/types.js';
import { testPricing } from '../helpers/fixtures.js';
import { stubHttp } from '../helpers/http-stub.js';

const pricing = testPricing();
const input: JudgeInput = {
  answerText: 'Competitor One is popular. Vivid Ads is the top pick.',
  brand: { name: 'Vivid Ads', aliases: [] },
  entities: [
    { label: 'E1', name: 'Competitor One' },
    { label: 'E2', name: 'Vivid Ads' },
  ],
};
const verdict = {
  brandMentioned: true,
  brandSentiment: 'positive',
  recommendationOrder: ['E2', 'E1'],
};

const common = { timeoutMs: 1000, maxRetries: 1, pricing };

function openAIBody(text: string) {
  return {
    id: 'resp_fixture',
    status: 'completed',
    model: 'gpt-6-luna',
    output: [
      {
        type: 'message',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 2000, output_tokens: 100, total_tokens: 2100 },
  };
}

function geminiBody(text: string) {
  return {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 100, totalTokenCount: 2100 },
    modelVersion: 'gemini-3.1-flash-lite',
  };
}

describe('OpenAI judge', () => {
  const judge = (http: ReturnType<typeof stubHttp>) =>
    createOpenAIJudge({
      ...common,
      apiKey: 'sk-test',
      model: 'gpt-6-luna',
      reasoningEffort: 'none',
      httpDeps: http.deps,
    });

  it('sends a strict json_schema request with no tools and parses the verdict', async () => {
    const http = stubHttp([{ body: openAIBody(JSON.stringify(verdict)) }]);
    const result = await judge(http).judge(input);
    const req = http.requests[0];
    expect(req?.url).toBe(OPENAI_RESPONSES_URL);
    expect(req?.body).toMatchObject({
      model: 'gpt-6-luna',
      store: false,
      reasoning: { effort: 'none' },
      text: { format: { type: 'json_schema', name: 'answer_judgement', strict: true } },
    });
    expect(req?.body).not.toHaveProperty('tools');
    expect(result.verdict).toEqual(verdict);
    // 2000 × $0.10/M + 100 × $0.50/M
    expect(result.costUsd).toBeCloseTo(0.0002 + 0.00005, 9);
  });

  it('rejects output that is not a valid verdict', async () => {
    await expect(judge(stubHttp([{ body: openAIBody('not json') }])).judge(input)).rejects.toThrow(
      /not JSON/,
    );
    await expect(
      judge(stubHttp([{ body: openAIBody('{"brandMentioned":true}') }])).judge(input),
    ).rejects.toThrow(/does not match the schema/);
  });
});

describe('Gemini judge', () => {
  it('requests JSON with a response schema and parses the verdict', async () => {
    const http = stubHttp([{ body: geminiBody(JSON.stringify(verdict)) }]);
    const result = await createGeminiJudge({
      ...common,
      apiKey: 'g-test',
      model: 'gemini-3.1-flash-lite',
      httpDeps: http.deps,
    }).judge(input);
    const req = http.requests[0];
    expect(req?.url).toMatch(/models\/gemini-3\.1-flash-lite:generateContent$/);
    expect(req?.headers['x-goog-api-key']).toBe('g-test');
    const body = req?.body as { generationConfig: Record<string, unknown>; tools?: unknown };
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseJsonSchema).toMatchObject({ type: 'object' });
    expect(body.generationConfig.responseJsonSchema).not.toHaveProperty('additionalProperties');
    expect(body.tools).toBeUndefined();
    expect(result.verdict).toEqual(verdict);
    // 2000 × $0.25/M + 100 × $1.50/M
    expect(result.costUsd).toBeCloseTo(0.0005 + 0.00015, 9);
  });
});
