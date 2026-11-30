/**
 * The example setup (examples/vivid-ads.json) loads through the same schemas as the API, and
 * loading it twice changes nothing the second time.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/errors.js';
import { readBrandSetup, seedBrandSetup, stripNoteKeys } from '../../src/seed/example.js';
import { getBrand } from '../../src/services/brands.js';
import { listQuestions } from '../../src/services/questions.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

const EXAMPLE = join(import.meta.dirname, '../../examples/vivid-ads.json');

describe('seed:example', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('validates the example file and drops "$" note keys', () => {
    const setup = readBrandSetup(EXAMPLE);
    expect(setup.brand.name).toBe('Vivid Ads');
    expect(setup.brand.domains).toEqual(['vividads.com.au']);
    expect(setup.competitors).toHaveLength(3);
    expect(setup.questions).toHaveLength(10);
    expect(stripNoteKeys({ $a: 1, b: [{ $c: 2, d: 3 }] })).toEqual({ b: [{ d: 3 }] });
  });

  it('seeds the brand, competitors and questions, and is safe to run again', async () => {
    const setup = readBrandSetup(EXAMPLE);
    const first = await seedBrandSetup(t.ctx, setup);
    expect(first).toMatchObject({
      brandName: 'Vivid Ads',
      brandCreated: true,
      competitorsExisting: [],
      questionsAdded: 10,
      questionsSkipped: 0,
    });
    expect(first.competitorsAdded).toHaveLength(3);

    const second = await seedBrandSetup(t.ctx, setup);
    expect(second).toMatchObject({
      brandId: first.brandId,
      brandCreated: false,
      competitorsAdded: [],
      questionsAdded: 0,
      questionsSkipped: 10,
    });
    expect(second.competitorsExisting).toHaveLength(3);

    const detail = await getBrand(t.ctx, first.brandId);
    expect(detail.competitors).toHaveLength(3);
    const qs = await listQuestions(t.ctx, first.brandId);
    expect(qs).toHaveLength(10);
    // Every example question names a location (D39) and has a category.
    expect(qs.every((q) => q.category !== 'general')).toBe(true);
  });

  it('rejects an invalid file with the field named, and adds nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seed-'));
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ brand: { name: 'Bad Brand', website: 'x.example' } }));
    let error: unknown;
    try {
      readBrandSetup(bad);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppError);
    expect(JSON.stringify((error as AppError).details)).toContain('website');
  });
});
