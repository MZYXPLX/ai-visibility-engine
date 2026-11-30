/**
 * JSON POST with a timeout and retries, shared by all real adapters.
 *
 * Retries (with exponential backoff and full jitter) on network errors, timeouts, 408, 429 and
 * 5xx, as all three providers' docs advise. When the response carries `Retry-After`, waits at
 * least that long (the providers ask clients to honour it). Never retries other 4xx, and lets an
 * adapter mark specific 429s as final (e.g. OpenAI's exhausted-credit errors).
 *
 * Errors never include request headers, so API keys cannot leak through error messages or logs.
 */
import type { Logger } from '../logger.js';

export interface HttpDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  /** 0..1, used for jitter. Injected so tests are deterministic. */
  random: () => number;
}

export const defaultHttpDeps: HttpDeps = {
  fetch: (...args) => globalThis.fetch(...args),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
};

export interface PostJsonOptions {
  /** Provider name, used in error messages and logs. */
  provider: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  /** Retries after the first attempt (so maxRetries=3 means up to 4 attempts). */
  maxRetries: number;
  /** Return true for an error response that must not be retried even though its status is retryable. */
  isFinal?: (status: number, body: unknown) => boolean;
  logger?: Logger | undefined;
  deps?: HttpDeps | undefined;
}

export const BASE_BACKOFF_MS = 1_000;
export const MAX_BACKOFF_MS = 30_000;
/** Upper bound on a provider-requested Retry-After, so one call cannot stall a scan for long. */
export const MAX_RETRY_AFTER_MS = 60_000;

export class EngineHttpError extends Error {
  constructor(
    public readonly provider: string,
    public readonly status: number | undefined,
    message: string,
    public readonly retryable: boolean,
  ) {
    super(`${provider}: ${message}`);
    this.name = 'EngineHttpError';
  }
}

export async function postJson(opts: PostJsonOptions): Promise<unknown> {
  const deps = opts.deps ?? defaultHttpDeps;
  let attempt = 0;
  for (;;) {
    let error: EngineHttpError;
    let retryAfterMs: number | undefined;
    try {
      const res = await fetchWithTimeout(opts, deps);
      const text = await res.text();
      const body = parseJson(text);
      if (res.ok) {
        if (body === undefined) {
          throw new EngineHttpError(opts.provider, res.status, 'response was not JSON', false);
        }
        return body;
      }
      const retryable =
        isRetryableStatus(res.status) && !(opts.isFinal?.(res.status, body) ?? false);
      error = new EngineHttpError(
        opts.provider,
        res.status,
        `HTTP ${res.status}: ${summariseErrorBody(body, text)}`,
        retryable,
      );
      retryAfterMs = parseRetryAfter(res.headers.get('retry-after'));
    } catch (err) {
      if (err instanceof EngineHttpError) throw err;
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      error = new EngineHttpError(
        opts.provider,
        undefined,
        timedOut ? `timed out after ${opts.timeoutMs} ms` : `network error: ${errorMessage(err)}`,
        true,
      );
    }

    if (!error.retryable || attempt >= opts.maxRetries) throw error;

    const backoff = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt) * deps.random();
    const waitMs = Math.max(backoff, Math.min(retryAfterMs ?? 0, MAX_RETRY_AFTER_MS));
    opts.logger?.warn(
      {
        provider: opts.provider,
        status: error.status,
        attempt: attempt + 1,
        waitMs: Math.round(waitMs),
      },
      'answer engine call failed, retrying',
    );
    await deps.sleep(waitMs);
    attempt += 1;
  }
}

async function fetchWithTimeout(opts: PostJsonOptions, deps: HttpDeps): Promise<Response> {
  return deps.fetch(opts.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...opts.headers },
    body: JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** Retry-After is either delta-seconds or an HTTP date. Returns milliseconds, or undefined. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** `error.message` (and type/code when present) from the usual `{ error: {...} }` body, else raw text. */
function summariseErrorBody(body: unknown, text: string): string {
  const err = (body as { error?: unknown } | undefined)?.error;
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const parts = [e.type, e.code, e.status, e.message].filter(
      (p): p is string | number => typeof p === 'string' || typeof p === 'number',
    );
    if (parts.length > 0) return parts.join(' / ').slice(0, 500);
  }
  return text.slice(0, 500) || '(empty body)';
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    return cause instanceof Error ? `${err.message} (${cause.message})` : err.message;
  }
  return String(err);
}

/** Error-body field `error.code` or `error.type`, for adapters' `isFinal` checks. */
export function errorCodeOf(body: unknown): string | undefined {
  const err = (body as { error?: unknown } | undefined)?.error;
  if (!err || typeof err !== 'object') return undefined;
  const e = err as Record<string, unknown>;
  if (typeof e.code === 'string') return e.code;
  if (typeof e.type === 'string') return e.type;
  return undefined;
}
