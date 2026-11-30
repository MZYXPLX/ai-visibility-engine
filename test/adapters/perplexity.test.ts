import { describe, expect, it } from 'vitest';
import {
  createPerplexityEngine,
  PERPLEXITY_AGENT_URL,
} from '../../src/engines/perplexity/index.js';
import { loadFixture, testPricing } from '../helpers/fixtures.js';
import { stubHttp } from '../helpers/http-stub.js';

const pricing = testPricing().engines.perplexity;
const fixture = loadFixture('perplexity/agent-web-search-response.json') as Record<string, unknown>;
const opts = { country: 'AU', language: 'en' };

function engine(http: ReturnType<typeof stubHttp>) {
  return createPerplexityEngine({
    apiKey: 'pplx-test',
    model: 'perplexity/sonar',
    pricing,
    timeoutMs: 1000,
    maxRetries: 1,
    httpDeps: http.deps,
  });
}

describe('Perplexity adapter', () => {
  it('sends an Agent API request with the web_search tool and user_location', async () => {
    const http = stubHttp([{ body: fixture }]);
    await engine(http).ask('Best custom signage printers?', opts);
    const req = http.requests[0];
    expect(req?.url).toBe(PERPLEXITY_AGENT_URL);
    expect(req?.headers.authorization).toBe('Bearer pplx-test');
    expect(req?.body).toEqual({
      model: 'perplexity/sonar',
      input: 'Best custom signage printers?',
      tools: [{ type: 'web_search', user_location: { country: 'AU' } }],
    });
  });

  it('parses text, search results as citations, queries, usage and the reported cost', async () => {
    const answer = await engine(stubHttp([{ body: fixture }])).ask('q', opts);
    expect(answer.text).toMatch(/^Acme Signage is a well-reviewed option/);
    expect(answer.citations).toEqual([
      {
        url: 'https://www.acme-signage.example/',
        title: 'Acme Signage - Custom signs and banners',
      },
      {
        url: 'https://blog.business-reviews.example/top-print-shops',
        title: 'Top print shops reviewed',
      },
    ]);
    expect(answer.searchQueries).toEqual(['custom signage printing australia']);
    expect(answer.searched).toBe(true);
    expect(answer.model).toBe('perplexity/sonar');
    expect(answer.usage).toMatchObject({
      inputTokens: 5400,
      outputTokens: 420,
      extra: { searchWebInvocations: 1 },
    });
    expect(answer.costUsd).toBe(0.0049);
  });

  it('computes cost from usage when the response has no cost block', async () => {
    const usage = { ...(fixture.usage as Record<string, unknown>) };
    delete usage.cost;
    const answer = await engine(stubHttp([{ body: { ...fixture, usage } }])).ask('q', opts);
    // 5400 × $0.25/M + 420 × $2.50/M + 1 search × $0.0025
    expect(answer.costUsd).toBeCloseTo(0.00135 + 0.00105 + 0.0025, 6);
  });

  it('prefers URL annotations over search results when present', async () => {
    const body = {
      status: 'completed',
      output: [
        {
          type: 'search_results',
          results: [{ url: 'https://a.example/' }, { url: 'https://b.example/' }],
        },
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: 'Answer.',
              annotations: [{ type: 'url_citation', url: 'https://b.example/' }],
            },
          ],
        },
      ],
    };
    const answer = await engine(stubHttp([{ body }])).ask('q', opts);
    expect(answer.citations).toEqual([{ url: 'https://b.example/', title: undefined }]);
  });

  it('retries a token rate limit, honouring Retry-After', async () => {
    const http = stubHttp([
      {
        status: 429,
        headers: { 'retry-after': '3' },
        body: {
          error: {
            message: 'Token rate limit exceeded (TPM).',
            type: 'token_rate_limit_exceeded',
            code: 429,
          },
        },
      },
      { body: fixture },
    ]);
    await engine(http).ask('q', opts);
    expect(http.sleeps).toEqual([3000]);
  });

  it('throws when there is no answer text', async () => {
    await expect(
      engine(stubHttp([{ body: { status: 'completed', output: [] } }])).ask('q', opts),
    ).rejects.toThrow(/no answer text/);
  });
});
