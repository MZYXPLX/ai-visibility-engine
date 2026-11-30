import { describe, expect, it } from 'vitest';
import { EngineHttpError, parseRetryAfter, postJson } from '../../src/engines/http.js';
import { stubHttp, timeoutError } from '../helpers/http-stub.js';

const base = {
  provider: 'test',
  url: 'https://api.provider.example/v1/answer',
  headers: { authorization: 'Bearer secret-key-never-in-errors' },
  body: { q: 'hello' },
  timeoutMs: 1000,
  maxRetries: 3,
};

describe('postJson', () => {
  it('returns the parsed body on success, sending JSON', async () => {
    const http = stubHttp([{ body: { ok: true } }]);
    await expect(postJson({ ...base, deps: http.deps })).resolves.toEqual({ ok: true });
    expect(http.requests[0]?.headers['content-type']).toBe('application/json');
    expect(http.requests[0]?.body).toEqual({ q: 'hello' });
  });

  it('retries 429 and 5xx with exponential backoff, then succeeds', async () => {
    const http = stubHttp([{ status: 429 }, { status: 503 }, { status: 500 }, { body: { ok: 1 } }]);
    await expect(postJson({ ...base, deps: http.deps })).resolves.toEqual({ ok: 1 });
    expect(http.requests).toHaveLength(4);
    expect(http.sleeps).toEqual([1000, 2000, 4000]); // random() = 1 in the stub
  });

  it('waits at least Retry-After when the provider sends it', async () => {
    const http = stubHttp([{ status: 429, headers: { 'retry-after': '7' } }, { body: {} }]);
    await postJson({ ...base, deps: http.deps });
    expect(http.sleeps).toEqual([7000]);
  });

  it('caps a huge Retry-After so one call cannot stall a scan', async () => {
    const http = stubHttp([{ status: 429, headers: { 'retry-after': '3600' } }, { body: {} }]);
    await postJson({ ...base, deps: http.deps });
    expect(http.sleeps).toEqual([60_000]);
  });

  it('retries timeouts and network errors', async () => {
    const http = stubHttp([
      { throws: timeoutError() },
      { throws: new TypeError('fetch failed') },
      { body: { ok: 2 } },
    ]);
    await expect(postJson({ ...base, deps: http.deps })).resolves.toEqual({ ok: 2 });
    expect(http.requests).toHaveLength(3);
  });

  it('gives up after maxRetries with the last error', async () => {
    const http = stubHttp(
      Array.from({ length: 4 }, () => ({
        status: 503,
        body: { error: { message: 'overloaded' } },
      })),
    );
    const err = await postJson({ ...base, deps: http.deps }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineHttpError);
    expect((err as EngineHttpError).status).toBe(503);
    expect((err as Error).message).toContain('overloaded');
    expect(http.requests).toHaveLength(4);
  });

  it('does not retry other 4xx', async () => {
    const http = stubHttp([
      { status: 400, body: { error: { message: 'bad input', type: 'invalid_request_error' } } },
    ]);
    const err = await postJson({ ...base, deps: http.deps }).catch((e: unknown) => e);
    expect((err as EngineHttpError).retryable).toBe(false);
    expect(http.requests).toHaveLength(1);
  });

  it('does not retry a 429 the adapter marks as final', async () => {
    const http = stubHttp([{ status: 429, body: { error: { code: 'insufficient_quota' } } }]);
    await expect(
      postJson({
        ...base,
        deps: http.deps,
        isFinal: (s, b) => s === 429 && JSON.stringify(b).includes('quota'),
      }),
    ).rejects.toThrow(/HTTP 429/);
    expect(http.requests).toHaveLength(1);
  });

  it('never puts request headers (API keys) in error messages', async () => {
    const http = stubHttp([{ status: 401, body: 'unauthorized' }]);
    const err = (await postJson({ ...base, deps: http.deps }).catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain('secret-key-never-in-errors');
  });
});

describe('parseRetryAfter', () => {
  it('parses seconds and HTTP dates', () => {
    expect(parseRetryAfter('2')).toBe(2000);
    expect(
      parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', Date.parse('2026-01-01T00:00:00Z')),
    ).toBe(10_000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
});
