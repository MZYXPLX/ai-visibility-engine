import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('server basics', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('GET /health is public and reports the database', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'ok' });
  });

  it('rejects /v1 requests without a bearer token', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/v1/brands' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: { code: 'unauthorized' } });
  });

  it('rejects a wrong bearer token', async () => {
    const res = await t.app.inject({
      method: 'GET',
      url: '/v1/brands',
      headers: { authorization: 'Bearer wrong-key-wrong-key' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('lets a valid token through to routing', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/v1/nope', headers: t.authHeader });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'not_found' } });
  });

  it('serves the OpenAPI document publicly', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json<{ openapi: string; paths: Record<string, unknown> }>();
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.paths).toHaveProperty('/health');
  });

  it('does not serve /docs in production unless DOCS_ENABLED=true', async () => {
    const prod = await createTestApp({ NODE_ENV: 'production' });
    try {
      expect((await prod.app.inject({ method: 'GET', url: '/docs/json' })).statusCode).toBe(401);
      const authed = await prod.app.inject({
        method: 'GET',
        url: '/docs/json',
        headers: prod.authHeader,
      });
      expect(authed.statusCode).toBe(404);
    } finally {
      await prod.close();
    }
    const enabled = await createTestApp({ NODE_ENV: 'production', DOCS_ENABLED: 'true' });
    try {
      expect((await enabled.app.inject({ method: 'GET', url: '/docs/json' })).statusCode).toBe(200);
    } finally {
      await enabled.close();
    }
  });

  it('migrations create every table', async () => {
    const result = await t.ctx.db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    );
    // Both drivers (pg, PGlite) return { rows }; the generic Db type leaves the result untyped.
    const { rows } = result as { rows: { table_name: string }[] };
    const names = rows.map((r) => r.table_name);
    expect(names).toEqual(
      expect.arrayContaining([
        'answers',
        'brands',
        'competitors',
        'extractions',
        'jobs',
        'questions',
        'scans',
      ]),
    );
  });
});
