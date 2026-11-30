import { describe, expect, it } from 'vitest';
import { createGeminiEngine } from '../../src/engines/gemini/index.js';
import type { Logger } from '../../src/logger.js';
import { loadFixture, testPricing } from '../helpers/fixtures.js';
import { stubHttp } from '../helpers/http-stub.js';

const pricing = testPricing().engines.gemini;
const fixture = loadFixture('gemini/grounded-response.json');
const opts = { country: 'AU', language: 'en' };

function engine(http: ReturnType<typeof stubHttp>) {
  return createGeminiEngine({
    apiKey: 'gm-test',
    model: 'gemini-3.8-flash',
    pricing,
    timeoutMs: 1000,
    maxRetries: 1,
    httpDeps: http.deps,
  });
}

describe('Gemini adapter', () => {
  it('sends generateContent with the google_search tool and the key header', async () => {
    const http = stubHttp([{ body: fixture }]);
    await engine(http).ask('Best custom signage printers?', opts);
    const req = http.requests[0];
    expect(req?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent',
    );
    expect(req?.headers['x-goog-api-key']).toBe('gm-test');
    expect(req?.body).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'Best custom signage printers?' }] }],
      tools: [{ google_search: {} }],
    });
  });

  it('parses text, grounding chunks (domain from title), queries, usage and cost', async () => {
    const answer = await engine(stubHttp([{ body: fixture }])).ask('q', opts);
    expect(answer.text).toMatch(/^For custom signage in Australia/);
    expect(answer.citations).toEqual([
      {
        url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/fixture-chunk-0',
        title: 'acme-signage.example',
        domain: 'acme-signage.example',
      },
      {
        url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/fixture-chunk-1',
        title: 'business-reviews.example',
        domain: 'business-reviews.example',
      },
      {
        // a title that is not a domain: raw title kept, domain unknown (null), never guessed
        url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/fixture-chunk-2',
        title: 'Signage buying guide',
        domain: null,
      },
    ]);
    expect(answer.searchQueries).toEqual([
      'custom signage printing australia',
      'best signage printers australia reviews',
    ]);
    expect(answer.searched).toBe(true);
    expect(answer.model).toBe('gemini-3.8-flash');
    expect(answer.usage).toMatchObject({ inputTokens: 1512, outputTokens: 420, totalTokens: 1932 });
    // (12 + 1500) × $1.50/M + (180 + 240) × $7.50/M + 2 queries × $0.014
    expect(answer.costUsd).toBeCloseTo(0.002268 + 0.00315 + 0.028, 6);
  });

  it('logs a warning for a source title that is not a domain', async () => {
    const warnings: unknown[] = [];
    const logger = { warn: (obj: unknown) => warnings.push(obj) } as unknown as Logger;
    const http = stubHttp([{ body: fixture }]);
    await createGeminiEngine({
      apiKey: 'gm-test',
      model: 'gemini-3.8-flash',
      pricing,
      timeoutMs: 1000,
      maxRetries: 1,
      httpDeps: http.deps,
      logger,
    }).ask('q', opts);
    expect(warnings).toEqual([{ engine: 'gemini', title: 'Signage buying guide' }]);
  });

  it('marks an ungrounded answer as not searched', async () => {
    const body = {
      candidates: [{ content: { parts: [{ text: 'From memory.' }] }, finishReason: 'STOP' }],
    };
    const answer = await engine(stubHttp([{ body }])).ask('q', opts);
    expect(answer.searched).toBe(false);
    expect(answer.citations).toEqual([]);
  });

  it('throws when the prompt is blocked or there is no text', async () => {
    await expect(
      engine(
        stubHttp([{ body: { candidates: [], promptFeedback: { blockReason: 'SAFETY' } } }]),
      ).ask('q', opts),
    ).rejects.toThrow(/blocked: SAFETY/);
    await expect(
      engine(
        stubHttp([
          { body: { candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }] } },
        ]),
      ).ask('q', opts),
    ).rejects.toThrow(/RECITATION/);
  });

  it('ignores thought parts in the answer text', async () => {
    const body = {
      candidates: [
        { content: { parts: [{ text: 'thinking…', thought: true }, { text: 'Final answer.' }] } },
      ],
    };
    const answer = await engine(stubHttp([{ body }])).ask('q', opts);
    expect(answer.text).toBe('Final answer.');
    expect(answer.citations).toEqual([]);
  });

  it('retries 503 then succeeds', async () => {
    const http = stubHttp([
      { status: 503, body: { error: { code: 503, status: 'UNAVAILABLE' } } },
      { body: fixture },
    ]);
    await engine(http).ask('q', opts);
    expect(http.requests).toHaveLength(2);
  });
});
