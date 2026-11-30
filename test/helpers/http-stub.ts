/**
 * Stub for the adapters' HTTP layer: queued responses instead of network calls, recorded
 * requests, and instant sleeps. No test ever reaches a real provider.
 */
import type { HttpDeps } from '../../src/engines/http.js';

export interface StubResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Throw this instead of responding (e.g. a timeout). */
  throws?: Error;
}

export interface RecordedRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export function stubHttp(responses: StubResponse[]) {
  const requests: RecordedRequest[] = [];
  const sleeps: number[] = [];
  const queue = [...responses];
  const deps: HttpDeps = {
    random: () => 1,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    fetch: (input, init) => {
      requests.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      });
      const next = queue.shift();
      if (!next) return Promise.reject(new Error('stubHttp: no more queued responses'));
      if (next.throws) return Promise.reject(next.throws);
      const text = typeof next.body === 'string' ? next.body : JSON.stringify(next.body ?? {});
      return Promise.resolve(
        new Response(text, { status: next.status ?? 200, headers: next.headers ?? {} }),
      );
    },
  };
  return { deps, requests, sleeps };
}

export function timeoutError(): Error {
  const err = new Error('The operation was aborted due to timeout');
  err.name = 'TimeoutError';
  return err;
}
