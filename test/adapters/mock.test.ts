import { describe, expect, it } from 'vitest';
import { createMockEngine } from '../../src/engines/mock/index.js';
import type { ScanContext } from '../../src/engines/types.js';

const opts = { country: 'AU', language: 'en' };
const questions = Array.from(
  { length: 40 },
  (_, i) => `Where can I buy custom product number ${i}?`,
);

function context(scanSeq: number): ScanContext {
  return {
    scanSeq,
    brand: { name: 'Acme Signage', domains: ['acme-signage.example'] },
    competitors: [
      { name: 'Banner Bros', domains: ['banner-bros.example'] },
      { name: 'Print Palace', domains: [] },
    ],
  };
}

const cfg = { drift: 0.3, costPerCallUsd: 0, failureRate: 0 };

describe('mock engine', () => {
  it('is deterministic for the same question and scan', async () => {
    const a = await createMockEngine(cfg, context(3)).ask(questions[0] as string, opts);
    const b = await createMockEngine(cfg, context(3)).ask(questions[0] as string, opts);
    expect(a).toEqual(b);
  });

  it('gives identical answers across scans with no drift, and changes some with drift', async () => {
    const texts = async (drift: number, seq: number) =>
      Promise.all(
        questions.map((q) => createMockEngine({ ...cfg, drift }, context(seq)).ask(q, opts)),
      ).then((r) => r.map((x) => x.text));
    expect(await texts(0, 1)).toEqual(await texts(0, 2));

    const [s1, s2] = [await texts(0.5, 1), await texts(0.5, 2)];
    const changed = s1.filter((t, i) => t !== s2[i]).length;
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThan(questions.length);
  });

  it('mixes answers mentioning the brand, only competitors, and neither', async () => {
    const answers = await Promise.all(
      questions.map((q) => createMockEngine(cfg, context(1)).ask(q, opts)),
    );
    const withBrand = answers.filter((a) => a.text.includes('Acme Signage'));
    const competitorOnly = answers.filter(
      (a) => !a.text.includes('Acme Signage') && /Banner Bros|Print Palace/.test(a.text),
    );
    const neither = answers.filter((a) => !/Acme Signage|Banner Bros|Print Palace/.test(a.text));
    expect(withBrand.length).toBeGreaterThan(0);
    expect(competitorOnly.length).toBeGreaterThan(0);
    expect(neither.length).toBeGreaterThan(0);
    for (const a of answers) expect(a.citations.length).toBeGreaterThan(0);
  });

  it('cites configured domains and fake .example domains only', async () => {
    const answers = await Promise.all(
      questions.map((q) => createMockEngine(cfg, context(1)).ask(q, opts)),
    );
    const hosts = new Set(answers.flatMap((a) => a.citations.map((c) => new URL(c.url).hostname)));
    for (const host of hosts) expect(host.endsWith('.example')).toBe(true);
    expect(hosts.has('print-palace.example')).toBe(true); // competitor without a configured domain
  });

  it('charges MOCK_COST_PER_CALL_USD and estimates with it', async () => {
    const engine = createMockEngine({ ...cfg, costPerCallUsd: 0.25 }, context(1));
    expect(engine.estimateCostUsd(10)).toBe(2.5);
    expect((await engine.ask('q', opts)).costUsd).toBe(0.25);
  });

  it('fails a MOCK_FAILURE_RATE share of calls', async () => {
    await expect(
      createMockEngine({ ...cfg, failureRate: 1 }, context(1)).ask('q', opts),
    ).rejects.toThrow(/simulated failure/);
  });
});
