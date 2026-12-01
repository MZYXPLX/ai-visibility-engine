/**
 * REST API v1 end to end, over Fastify's inject (real routing, auth, validation and response
 * serialisation through the zod output schemas): brand → competitors → questions → estimate →
 * scan → status → metrics → cited sources. Also the error shape for each error code, input
 * shorthands, and the OpenAPI document.
 */
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { answers, brands, extractions, type Citation } from '../../src/db/schema.js';
import { OPERATIONS } from '../../src/operations/index.js';
import { V1_ROUTES } from '../../src/api/routes/v1.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

async function app(overrides: Record<string, string> = {}) {
  t = await createTestApp(overrides);
  const current = t;
  const call = async <T = Record<string, unknown>>(
    method: 'GET' | 'POST',
    url: string,
    payload?: unknown,
  ) => {
    const res = await current.app.inject({
      method,
      url,
      headers: current.authHeader,
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
    return { status: res.statusCode, body: res.json<T>() };
  };
  return { t: current, call };
}

const VIVID = {
  name: 'Vivid Ads',
  domains: ['https://www.vividads.com.au/'],
  aliases: ['Vivid Ads Australia', { value: 'VA Print', caseSensitive: true }],
  competitors: [
    { name: 'Competitor One', domains: ['competitor-one.example'] },
    { name: 'Competitor Two', domains: ['competitor-two.example'], aliases: ['C2 Signs'] },
  ],
};

interface BrandBody {
  brand: { id: string; domains: string[]; aliases: unknown[] };
  competitors: { id: string; name: string }[];
}

describe('REST v1: the core loop', () => {
  it('creates a brand, adds questions, runs a scan and reads metrics and sources', async () => {
    const { t, call } = await app();

    // Brand with competitors; alias shorthand; domain normalised.
    const created = await call<BrandBody>('POST', '/v1/brands', VIVID);
    expect(created.status).toBe(201);
    const brandId = created.body.brand.id;
    expect(created.body.brand.domains).toEqual(['vividads.com.au']);
    expect(created.body.brand.aliases).toEqual([
      { value: 'Vivid Ads Australia' },
      { value: 'VA Print', caseSensitive: true },
    ]);
    expect(created.body.competitors.map((c) => c.name)).toEqual([
      'Competitor One',
      'Competitor Two',
    ]);

    const more = await call('POST', `/v1/brands/${brandId}/competitors`, {
      competitors: [{ name: 'Competitor Three' }],
    });
    expect(more.status).toBe(201);
    expect((await call<BrandBody>('GET', `/v1/brands/${brandId}`)).body.competitors).toHaveLength(
      3,
    );

    // Questions: strings and objects; a duplicate is skipped, not an error.
    const added = await call<{ created: { id: string }[]; skipped: { text: string }[] }>(
      'POST',
      `/v1/brands/${brandId}/questions`,
      {
        questions: [
          { text: 'Best banner printing in Melbourne?', category: 'banners' },
          'Who prints corflute signs in Brisbane?',
          { text: 'Cheap pull-up banners in Australia?', category: 'banners', tags: ['price'] },
          'best banner printing in  melbourne?',
        ],
      },
    );
    expect(added.status).toBe(200);
    expect(added.body.created).toHaveLength(3);
    expect(added.body.skipped).toEqual([
      expect.objectContaining({ reason: 'duplicate', text: 'best banner printing in melbourne?' }),
    ]);
    const banners = await call<{ questions: unknown[] }>(
      'GET',
      `/v1/brands/${brandId}/questions?category=banners`,
    );
    expect(banners.body.questions).toHaveLength(2);

    const summary = await call<{ brands: Record<string, unknown>[] }>('GET', '/v1/brands');
    expect(summary.body.brands).toEqual([
      expect.objectContaining({
        id: brandId,
        name: 'Vivid Ads',
        competitorCount: 3,
        activeQuestionCount: 3,
        latestScan: null,
      }),
    ]);

    // Estimate, then run.
    const estimate = await call<{ totalUsd: number; withinCap: boolean; lines: unknown[] }>(
      'POST',
      '/v1/scans/estimate',
      { brandId },
    );
    expect(estimate.status).toBe(200);
    expect(estimate.body).toMatchObject({ withinCap: true, questionCount: 3, engines: ['mock'] });
    expect(estimate.body.lines).toHaveLength(2);

    const started = await call<{ scanId: string; seq: number; status: string }>(
      'POST',
      '/v1/scans',
      { brandId },
    );
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({ seq: 1, status: 'queued' });
    const { scanId } = started.body;
    expect((await call('GET', `/v1/scans/${scanId}`)).body).toMatchObject({ status: 'queued' });

    await t.worker.drain();
    const status = await call<Record<string, unknown>>('GET', `/v1/scans/${scanId}`);
    expect(status.body).toMatchObject({
      scanId,
      brandId,
      status: 'completed',
      stopReason: null,
      triggeredBy: 'api',
      progress: { expectedAnswers: 3, answered: 3, failed: 0, skipped: 0 },
      actualCostUsd: 0,
    });
    // Timestamps are ISO strings in JSON.
    expect(status.body.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Metrics, default (latest finished scan) and filtered by query string.
    const metrics = await call<{
      scans: {
        scanId: string;
        metrics: {
          answers: { analysed: number };
          topCitedDomains: { domain: string; answers: number }[];
        };
        change: unknown;
      }[];
    }>('GET', `/v1/brands/${brandId}/metrics?topDomains=50`);
    expect(metrics.status).toBe(200);
    expect(metrics.body.scans).toHaveLength(1);
    expect(metrics.body.scans[0]).toMatchObject({ scanId, change: null });
    expect(metrics.body.scans[0]!.metrics.answers.analysed).toBe(3);
    const filtered = await call<{ scans: { metrics: { answers: { total: number } } }[] }>(
      'GET',
      `/v1/brands/${brandId}/metrics?engines=mock&category=banners&limit=5`,
    );
    expect(filtered.body.scans[0]!.metrics.answers.total).toBe(2);

    // Sources agree with the metrics' top cited domains.
    const sources = await call<{
      scan: { scanId: string };
      analysedAnswers: number;
      totalDomains: number;
      domains: {
        domain: string;
        answers: number;
        urlCount: number;
        urls: { engines: string[] }[];
      }[];
    }>('GET', `/v1/brands/${brandId}/sources?limit=100&urlsPerDomain=50`);
    expect(sources.status).toBe(200);
    expect(sources.body.scan.scanId).toBe(scanId);
    expect(sources.body.analysedAnswers).toBe(3);
    expect(sources.body.domains.map((d) => [d.domain, d.answers])).toEqual(
      metrics.body.scans[0]!.metrics.topCitedDomains.map((d) => [d.domain, d.answers]),
    );
    expect(sources.body.totalDomains).toBe(sources.body.domains.length);
    for (const d of sources.body.domains) {
      expect(d.urls).toHaveLength(d.urlCount);
      expect(d.urls.every((u) => u.engines.includes('mock'))).toBe(true);
    }
    const one = sources.body.domains[0]!;
    const onlyOne = await call<{ domains: { domain: string }[] }>(
      'GET',
      `/v1/brands/${brandId}/sources?domain=${encodeURIComponent(`https://www.${one.domain}/x`)}`,
    );
    expect(onlyOne.body.domains.map((d) => d.domain)).toEqual([one.domain]);

    // Deactivate (idempotent); the question stays in "all".
    const qid = added.body.created[0]!.id;
    for (let i = 0; i < 2; i++) {
      const res = await call<{ question: { active: boolean } }>(
        'POST',
        `/v1/brands/${brandId}/questions/${qid}/deactivate`,
      );
      expect(res.status).toBe(200);
      expect(res.body.question.active).toBe(false);
    }
    const active = await call<{ questions: unknown[] }>('GET', `/v1/brands/${brandId}/questions`);
    const all = await call<{ questions: unknown[] }>(
      'GET',
      `/v1/brands/${brandId}/questions?active=all`,
    );
    const inactive = await call<{ questions: unknown[] }>(
      'GET',
      `/v1/brands/${brandId}/questions?active=false`,
    );
    expect([active.body.questions.length, all.body.questions.length]).toEqual([2, 3]);
    expect(inactive.body.questions).toHaveLength(1);
  });
});

describe('REST v1: errors', () => {
  it('uses one error shape with the right status for each code', async () => {
    const { t, call } = await app({ MOCK_COST_PER_CALL_USD: '1', MAX_SCAN_COST_USD: '1' });
    const created = await call<BrandBody>('POST', '/v1/brands', VIVID);
    const brandId = created.body.brand.id;

    // 409 conflict, with the existing id.
    const dup = await call('POST', '/v1/brands', { name: 'VIVID ADS' });
    expect(dup).toEqual({
      status: 409,
      body: {
        error: {
          code: 'conflict',
          message: 'A brand named "Vivid Ads" already exists',
          details: { brandId },
        },
      },
    });

    // 404 not found.
    const missing = await call('GET', '/v1/scans/00000000-0000-4000-8000-000000000000');
    expect(missing).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });

    // 400 validation: bad id, unknown key, unknown engine, bad number, empty list.
    for (const [method, url, body] of [
      ['GET', '/v1/brands/not-a-uuid', undefined],
      ['POST', '/v1/brands', { name: 'X', website: 'x.com' }],
      ['GET', `/v1/brands/${brandId}/metrics?engines=chatgpt`, undefined],
      ['GET', `/v1/brands/${brandId}/metrics?limit=0`, undefined],
      ['GET', `/v1/brands/${brandId}/metrics?limit=101`, undefined],
      ['GET', `/v1/brands/${brandId}/sources?limit=101`, undefined],
      ['POST', `/v1/brands/${brandId}/questions`, { questions: [] }],
      ['POST', '/v1/brands', { name: 'Y', domains: ['not a domain'] }],
    ] as const) {
      const res = await call(method, url, body);
      expect(res.status, `${method} ${url}`).toBe(400);
      expect(res.body).toMatchObject({ error: { code: 'validation_error' } });
    }

    // 422: no question yet, then the cost cap with the estimate in details.
    const noQuestions = await call('POST', '/v1/scans', { brandId });
    expect(noQuestions).toMatchObject({
      status: 400,
      body: { error: { code: 'validation_error' } },
    });
    await call('POST', `/v1/brands/${brandId}/questions`, { questions: ['A?', 'B?'] });
    const capped = await call('POST', '/v1/scans', { brandId });
    expect(capped).toMatchObject({
      status: 422,
      body: {
        error: {
          code: 'cost_cap_exceeded',
          details: { estimate: { totalUsd: 2, maxScanCostUsd: 1, withinCap: false } },
        },
      },
    });
    const engine = await call('POST', '/v1/scans/estimate', { brandId, engines: 'openai' });
    expect(engine).toMatchObject({
      status: 422,
      body: { error: { code: 'no_engines_available' } },
    });
    expect(JSON.stringify(engine.body)).toContain('not enabled on this server');

    // 401 is documented and shaped the same.
    const anon = await t.app.inject({ method: 'GET', url: `/v1/brands/${brandId}` });
    expect(anon.statusCode).toBe(401);
    expect(anon.json()).toMatchObject({ error: { code: 'unauthorized' } });
  });

  it('creates a brand and its competitors all or nothing', async () => {
    const { t, call } = await app();
    const res = await call('POST', '/v1/brands', {
      name: 'Vivid Ads',
      competitors: [{ name: 'Same' }, { name: 'same' }],
    });
    expect(res).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } });
    expect(await t.ctx.db.select().from(brands)).toHaveLength(0);
    // So the same call can simply be retried once fixed.
    const ok = await call('POST', '/v1/brands', {
      name: 'Vivid Ads',
      competitors: [{ name: 'Same' }],
    });
    expect(ok.status).toBe(201);
  });
});

describe('REST v1: cited sources', () => {
  it('counts answers per domain and URL, and reports sources with an unknown domain', async () => {
    const { t, call } = await app();
    const created = await call<BrandBody>('POST', '/v1/brands', VIVID);
    const brandId = created.body.brand.id;
    const empty = await call('GET', `/v1/brands/${brandId}/sources`);
    expect(empty.body).toMatchObject({ scan: null, analysedAnswers: 0, domains: [] });

    await call('POST', `/v1/brands/${brandId}/questions`, { questions: ['Q?'] });
    const { body } = await call<{ scanId: string }>('POST', '/v1/scans', { brandId });
    await t.worker.drain();

    type Sources = {
      analysedAnswers: number;
      unknownDomainCitations: number;
      domains: {
        domain: string;
        owner: string | null;
        competitorId: string | null;
        answers: number;
        urls: { url: string; title: string | null; answers: number }[];
      }[];
    };
    const url = `/v1/brands/${brandId}/sources?domain=competitor-one.example`;
    const before = (await call<Sources>('GET', url)).body;
    const baseAnswers = before.domains[0]?.answers ?? 0;
    const baseUrlA =
      before.domains[0]?.urls.find((u) => u.url === 'https://competitor-one.example/a')?.answers ??
      0;

    // Three hand-made answers in the same scan. A cites the competitor twice (two URLs, one with
    // www) plus a redirect whose domain is unknown; B cites URL a again; C is not extracted, so
    // it is not counted at all.
    const [stored] = await t.ctx.db.select().from(answers).where(eq(answers.scanId, body.scanId));
    const answer = (sampleIndex: number, citations: Citation[]) => ({
      scanId: body.scanId,
      questionId: stored!.questionId,
      engine: 'mock' as const,
      sampleIndex,
      model: 'm',
      rawText: 'text',
      citations,
      searched: true,
    });
    const [a, b] = await t.ctx.db
      .insert(answers)
      .values([
        answer(1, [
          { url: 'https://competitor-one.example/a', title: 'Page A' },
          { url: 'https://www.competitor-one.example/b' },
          { url: 'https://vertexaisearch.cloud.google.com/r/1', title: 'A page', domain: null },
        ]),
        answer(2, [{ url: 'https://competitor-one.example/a' }]),
        answer(3, [{ url: 'https://competitor-one.example/c' }]),
      ])
      .returning();
    for (const row of [a!, b!]) {
      await t.ctx.db.insert(extractions).values({
        answerId: row.id,
        brandMentioned: false,
        brandCited: false,
        extractorVersion: 'test',
      });
    }

    const after = (await call<Sources>('GET', url)).body;
    expect(after.analysedAnswers).toBe(before.analysedAnswers + 2);
    expect(after.unknownDomainCitations).toBe(before.unknownDomainCitations + 1);
    expect(after.domains).toHaveLength(1);
    const [d] = after.domains;
    expect(d).toMatchObject({
      domain: 'competitor-one.example',
      owner: 'competitor',
      competitorId: created.body.competitors[0]!.id,
      answers: baseAnswers + 2, // A counts once despite citing two URLs
    });
    expect(d!.urls.find((u) => u.url === 'https://competitor-one.example/a')).toMatchObject({
      title: 'Page A',
      answers: baseUrlA + 2,
    });
    expect(d!.urls.some((u) => u.url.endsWith('/c'))).toBe(false); // C was never extracted
  });
});

describe('OpenAPI', () => {
  it('documents every operation with its schemas', async () => {
    const { t } = await app();
    const res = await t.app.inject({ method: 'GET', url: '/docs/json' });
    const doc = res.json<{
      paths: Record<string, Record<string, Record<string, unknown>>>;
    }>();
    const ids = Object.values(doc.paths).flatMap((p) => Object.values(p).map((o) => o.operationId));
    expect(new Set(ids)).toEqual(new Set([...OPERATIONS.map((o) => o.name), undefined]));
    expect(V1_ROUTES).toHaveLength(OPERATIONS.length);

    const post = doc.paths['/v1/scans']!.post!;
    expect(post).toHaveProperty('requestBody');
    expect(Object.keys(post.responses as object)).toEqual(
      expect.arrayContaining(['202', '400', '401', '422']),
    );
    const metrics = doc.paths['/v1/brands/{brandId}/metrics']!.get!;
    const names = (metrics.parameters as { name: string; in: string }[]).map(
      (p) => `${p.in}:${p.name}`,
    );
    expect(names).toEqual(
      expect.arrayContaining(['path:brandId', 'query:engines', 'query:from', 'query:limit']),
    );
    expect(doc.paths['/v1/engines']?.get?.operationId).toBe('list_engines');
  });

  it('lists the engines at GET /v1/engines', async () => {
    const { call } = await app();
    const res = await call<{ engines: Record<string, unknown>[] }>('GET', '/v1/engines');
    expect(res.status).toBe(200);
    expect(res.body.engines).toEqual([
      {
        id: 'openai',
        available: false,
        isMock: false,
        model: 'gpt-6.2-astra',
        reason: 'not enabled on this server (ENGINES setting)',
      },
      {
        id: 'gemini',
        available: false,
        isMock: false,
        model: 'gemini-3.8-flash',
        reason: 'not enabled on this server (ENGINES setting)',
      },
      {
        id: 'perplexity',
        available: false,
        isMock: false,
        model: 'perplexity/sonar',
        reason: 'not enabled on this server (ENGINES setting)',
      },
      { id: 'mock', available: true, isMock: true, model: 'mock-1', reason: null },
    ]);
  });
});
