import { describe, expect, it } from 'vitest';
import { isAuthorized, isPublicPath } from '../../src/api/auth.js';
import { isDocsEnabled, loadEnv } from '../../src/config/env.js';

const base = { DATABASE_URL: 'pglite://memory', API_KEY: 'a-long-enough-api-key' };

describe('loadEnv', () => {
  it('applies defaults', () => {
    const env = loadEnv(base);
    expect(env.PORT).toBe(3000);
    expect(env.MAX_SCAN_COST_USD).toBe(15);
    expect(env.OPENAI_SEARCH_MODE).toBe('auto');
    expect(env.ENGINES).toEqual(['openai', 'gemini', 'perplexity']);
    expect(env.EXTRACTOR_PROVIDER).toBe('openai');
    expect(env.MOCK_COST_PER_CALL_USD).toBe(0);
    expect(env.MIGRATE_ON_START).toBe(true);
  });

  it('treats empty provider keys as not set', () => {
    const env = loadEnv({ ...base, OPENAI_API_KEY: '', GEMINI_API_KEY: '   ' });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GEMINI_API_KEY).toBeUndefined();
  });

  it('parses and de-duplicates ENGINES', () => {
    expect(loadEnv({ ...base, ENGINES: 'mock, mock ,openai' }).ENGINES).toEqual(['mock', 'openai']);
  });

  it('rejects unknown engines and short API keys with one readable error', () => {
    const attempt = () => loadEnv({ ...base, ENGINES: 'bing', API_KEY: 'short' });
    expect(attempt).toThrow(/ENGINES: Unknown engine "bing"/);
    expect(attempt).toThrow(/API_KEY: API_KEY must be at least 16 characters/);
  });

  it('requires DATABASE_URL', () => {
    expect(() => loadEnv({ API_KEY: base.API_KEY })).toThrow(/DATABASE_URL/);
  });
});

describe('auth helpers', () => {
  it('accepts only the exact bearer key', () => {
    expect(isAuthorized('Bearer secret-key', 'secret-key')).toBe(true);
    expect(isAuthorized('bearer secret-key', 'secret-key')).toBe(true);
    expect(isAuthorized('Bearer secret-key-2', 'secret-key')).toBe(false);
    expect(isAuthorized('secret-key', 'secret-key')).toBe(false);
    expect(isAuthorized(undefined, 'secret-key')).toBe(false);
  });

  it('treats only /health and /docs as public', () => {
    expect(isPublicPath('/health')).toBe(true);
    expect(isPublicPath('/docs/json')).toBe(true);
    expect(isPublicPath('/v1/brands')).toBe(false);
    expect(isPublicPath('/mcp')).toBe(false);
    expect(isPublicPath('/healthz')).toBe(false);
  });

  it('makes /docs private when docs are disabled', () => {
    expect(isPublicPath('/docs/json', false)).toBe(false);
    expect(isPublicPath('/health', false)).toBe(true);
  });

  it('turns /docs off by default in production only, and DOCS_ENABLED overrides', () => {
    expect(isDocsEnabled({ NODE_ENV: 'development', DOCS_ENABLED: undefined })).toBe(true);
    expect(isDocsEnabled({ NODE_ENV: 'production', DOCS_ENABLED: undefined })).toBe(false);
    expect(isDocsEnabled({ NODE_ENV: 'production', DOCS_ENABLED: true })).toBe(true);
    expect(isDocsEnabled({ NODE_ENV: 'development', DOCS_ENABLED: false })).toBe(false);
    expect(loadEnv({ ...base, DOCS_ENABLED: 'true' }).DOCS_ENABLED).toBe(true);
    expect(loadEnv(base).DOCS_ENABLED).toBeUndefined();
    expect(loadEnv({ ...base, DOCS_ENABLED: '' }).DOCS_ENABLED).toBeUndefined();
  });
});
