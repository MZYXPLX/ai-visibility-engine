/**
 * Environment configuration: the single place where process.env is read.
 *
 * Every variable is validated with zod at startup, so a typo fails fast with a clear message.
 * An engine whose API key is not set is simply unavailable (see src/engines/registry.ts); that
 * is not a configuration error. `.env.example` documents every variable listed here.
 */
import { z } from 'zod';

/** Engine ids the engine knows about. `mock` needs no key and is enabled only when listed in ENGINES. */
export const ENGINE_IDS = ['openai', 'gemini', 'perplexity', 'mock'] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

export const EXTRACTOR_PROVIDERS = ['openai', 'gemini', 'mock', 'none'] as const;
export type ExtractorProvider = (typeof EXTRACTOR_PROVIDERS)[number];

/** Empty strings in .env files mean "not set". */
const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const nonNegativeNumber = (fallback: number) => z.coerce.number().nonnegative().default(fallback);

const booleanFlag = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === 'true' || v === '1'));

const engineList = z
  .string()
  .default('openai,gemini,perplexity')
  .transform((v, ctx) => {
    const ids = v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const id of ids) {
      if (!(ENGINE_IDS as readonly string[]).includes(id)) {
        ctx.addIssue({ code: 'custom', message: `Unknown engine "${id}" in ENGINES` });
      }
    }
    return [...new Set(ids)] as EngineId[];
  });

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: positiveInt(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  /** Serve the OpenAPI JSON and UI at /docs. Unset = on, except when NODE_ENV=production. */
  DOCS_ENABLED: z
    .enum(['true', 'false', '1', '0', ''])
    .optional()
    .transform((v) => (v === undefined || v === '' ? undefined : v === 'true' || v === '1')),

  /** postgres://user:pass@host:5432/db for Postgres, or pglite://memory / pglite://./data/pglite for embedded PGlite. */
  DATABASE_URL: z.string().min(1),
  /** Apply committed migrations when the server starts. */
  MIGRATE_ON_START: booleanFlag(true),

  /** Shared secret for `Authorization: Bearer <API_KEY>` on REST and MCP HTTP. */
  API_KEY: z.string().min(16, 'API_KEY must be at least 16 characters'),

  /** Engines to use when available, comma-separated. Use `mock` to run with no provider keys. */
  ENGINES: engineList,

  /**
   * Model overrides. When unset, each engine uses `defaultModel` from the pricing file, so the
   * model and its price always come from the same reviewed configuration.
   */
  OPENAI_API_KEY: optionalString,
  OPENAI_MODEL: optionalString,
  /**
   * `auto`: the model decides whether to search, like the consumer app. `required`: every
   * question must trigger a search (tool_choice "required"). Each answer records `searched`.
   */
  OPENAI_SEARCH_MODE: z.enum(['auto', 'required']).default('auto'),
  GEMINI_API_KEY: optionalString,
  GEMINI_MODEL: optionalString,
  PERPLEXITY_API_KEY: optionalString,
  PERPLEXITY_MODEL: optionalString,

  /** Prices, default models and estimate assumptions (JSON). Relative paths resolve from the working directory. */
  PRICING_FILE: optionalString,

  /** Per-provider limits for answer-engine calls. */
  ENGINE_TIMEOUT_MS: positiveInt(90_000),
  ENGINE_MAX_RETRIES: z.coerce.number().int().min(0).default(3),
  OPENAI_CONCURRENCY: positiveInt(4),
  GEMINI_CONCURRENCY: positiveInt(4),
  PERPLEXITY_CONCURRENCY: positiveInt(4),

  /** LLM layer of extraction (position order + sentiment). `none` = deterministic only. */
  EXTRACTOR_PROVIDER: z.enum(EXTRACTOR_PROVIDERS).default('openai'),
  EXTRACTOR_MODEL: optionalString,
  /**
   * OpenAI extractor only: `reasoning.effort` sent with each call. "none" (default) keeps the
   * cost of a simple classification low; gpt-6-luna documents none|low|medium|high|xhigh|max.
   * Empty = do not send the parameter (for a model that does not support reasoning settings).
   */
  EXTRACTOR_REASONING_EFFORT: z
    .enum(['none', 'low', 'medium', 'high', 'xhigh', 'max', ''])
    .default('none')
    .transform((v) => (v === '' ? undefined : v)),

  /** A scan whose estimated cost (answers + extraction) is above this is refused. */
  MAX_SCAN_COST_USD: nonNegativeNumber(15),

  /** Run the scan worker in this process. Turn off to run API-only instances. */
  WORKER_ENABLED: booleanFlag(true),
  /** How often an idle worker checks for queued jobs. */
  WORKER_POLL_MS: positiveInt(1000),
  /**
   * A running job whose lock is older than this is considered crashed and is claimed again.
   * The worker renews the lock while a job runs, so long scans are not affected.
   */
  JOB_LEASE_MS: positiveInt(300_000),
  /** Attempts per job before it is marked failed (a failed scan job marks the scan failed). */
  JOB_MAX_ATTEMPTS: positiveInt(3),

  /** Mock engine: share of answers that change between consecutive scans (0..1). */
  MOCK_DRIFT: z.coerce.number().min(0).max(1).default(0.3),
  /** Mock engine: pretend cost per call, so the cost cap can be exercised without real spend. */
  MOCK_COST_PER_CALL_USD: nonNegativeNumber(0),
  /** Mock engine: share of calls that fail (0..1), to exercise `partial` scans. */
  MOCK_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
});

export type Env = z.infer<typeof envSchema>;

/** /docs is on unless NODE_ENV=production; DOCS_ENABLED overrides either way. */
export function isDocsEnabled(env: Pick<Env, 'DOCS_ENABLED' | 'NODE_ENV'>): boolean {
  return env.DOCS_ENABLED ?? env.NODE_ENV !== 'production';
}

/** Parse an env-like record. Throws one readable error listing every invalid variable. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}
