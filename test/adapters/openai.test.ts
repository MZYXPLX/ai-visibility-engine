import { describe, expect, it } from 'vitest';
import { createOpenAIEngine, OPENAI_RESPONSES_URL } from '../../src/engines/openai/index.js';
import { loadFixture, testPricing } from '../helpers/fixtures.js';
import { stubHttp } from '../helpers/http-stub.js';

const pricing = testPricing().engines.openai;
const fixture = loadFixture('openai/web-search-response.json');
const opts = { country: 'AU', language: 'en' };

function engine(http: ReturnType<typeof stubHttp>, model = 'gpt-6.2-astra') {
  return createOpenAIEngine({
    apiKey: 'sk-test',
    model,
    pricing,
    timeoutMs: 1000,
    maxRetries: 2,
    httpDeps: http.deps,
  });
}

describe('OpenAI adapter', () => {
  it('sends a Responses API request with web_search and the brand country', async () => {
    const http = stubHttp([{ body: fixture }]);
    await engine(http).ask('Best custom signage printers?', opts);
    const req = http.requests[0];
    expect(req?.url).toBe(OPENAI_RESPONSES_URL);
    expect(req?.headers.authorization).toBe('Bearer sk-test');
    expect(req?.body).toEqual({
      model: 'gpt-6.2-astra',
      input: 'Best custom signage printers?',
      tools: [{ type: 'web_search', user_location: { type: 'approximate', country: 'AU' } }],
      store: false,
    });
  });

  it('parses text, de-duplicated citations, queries, usage and cost from the fixture', async () => {
    const answer = await engine(stubHttp([{ body: fixture }])).ask('q', opts);
    expect(answer.text).toMatch(/^Acme Signage is a popular choice/);
    expect(answer.citations).toEqual([
      {
        url: 'https://www.acme-signage.example/?utm_source=chatgpt.com',
        title: 'Acme Signage | Custom signs',
      },
      { url: 'https://banner-bros.example/', title: 'Banner Bros' },
      {
        url: 'https://blog.business-reviews.example/top-print-shops?utm_source=chatgpt.com',
        title: 'Top print shops reviewed',
      },
    ]);
    expect(answer.searchQueries).toEqual(['best custom signage printing australia']);
    expect(answer.model).toBe('gpt-6.2-astra');
    expect(answer.usage).toMatchObject({ inputTokens: 9120, outputTokens: 850, totalTokens: 9970 });
    // 9120 × $8/M + 850 × $40/M + 1 search × $0.01
    expect(answer.costUsd).toBeCloseTo(0.07296 + 0.034 + 0.01, 6);
    expect(answer.rawResponse).toEqual(fixture);
  });

  it('falls back to counting search actions when tool_usage is omitted', async () => {
    const { tool_usage: _omit, ...withoutToolUsage } = fixture as Record<string, unknown>;
    const answer = await engine(stubHttp([{ body: withoutToolUsage }])).ask('q', opts);
    expect(answer.usage?.extra?.webSearchRequests).toBe(1);
  });

  it('throws on a refusal', async () => {
    const body = {
      status: 'completed',
      output: [
        { type: 'message', content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] },
      ],
    };
    await expect(engine(stubHttp([{ body }])).ask('q', opts)).rejects.toThrow(/refused/);
  });

  it('throws when the response failed or has no text', async () => {
    await expect(
      engine(
        stubHttp([{ body: { status: 'failed', output: [], error: { message: 'boom' } } }]),
      ).ask('q', opts),
    ).rejects.toThrow(/failed: boom/);
    await expect(
      engine(stubHttp([{ body: { status: 'incomplete', output: [] } }])).ask('q', opts),
    ).rejects.toThrow(/no answer text/);
  });

  it('retries a rate limit but not an exhausted quota', async () => {
    const retried = stubHttp([
      { status: 429, body: { error: { type: 'rate_limit_error', code: 'rate_limit_exceeded' } } },
      { body: fixture },
    ]);
    await engine(retried).ask('q', opts);
    expect(retried.requests).toHaveLength(2);

    const quota = stubHttp([
      { status: 429, body: { error: { type: 'insufficient_quota', code: 'insufficient_quota' } } },
    ]);
    await expect(engine(quota).ask('q', opts)).rejects.toThrow(/HTTP 429/);
    expect(quota.requests).toHaveLength(1);
  });

  it('estimates cost from the pricing file and refuses unpriced models', () => {
    // per question: 12000 × $8/M + 1500 × $40/M + 2 searches × $0.01 = 0.096 + 0.06 + 0.02
    expect(engine(stubHttp([])).estimateCostUsd(10)).toBeCloseTo(1.76, 6);
    expect(() => engine(stubHttp([]), 'gpt-unknown')).toThrow(/no price for model "gpt-unknown"/);
  });
});
