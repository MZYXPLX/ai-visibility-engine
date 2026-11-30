/**
 * Mock answer engine: realistic, deterministic answers with citations and no API key, so the
 * whole system (scans, extraction, metrics, REST, MCP) runs end to end with ENGINES=mock.
 *
 * Determinism: each answer is generated from a seed hashed from (question, engine, variant).
 * The variant is 0 (stable answer) unless this question "drifts" in this scan, which happens for
 * a MOCK_DRIFT share of questions per scan (decided by hashing the scan sequence number). So the
 * same scan always produces the same answers, and consecutive scans differ a little.
 *
 * Third-party citation domains end in `.example` (reserved, never real). Competitors without a
 * configured domain get `<slug>.example`.
 */
import { createHash } from 'node:crypto';
import { roundUsd } from '../pricing.js';
import {
  EngineResponseError,
  type AnswerEngine,
  type AskOptions,
  type Citation,
  type RawAnswer,
  type ScanContext,
} from '../types.js';

export const MOCK_MODEL = 'mock-1';

export interface MockConfig {
  drift: number;
  costPerCallUsd: number;
  failureRate: number;
}

type Scenario = 'brand_first' | 'brand_later' | 'brand_negative' | 'competitors_only' | 'neither';

/** Cumulative weights: how often each kind of answer appears. */
const SCENARIOS: [Scenario, number][] = [
  ['brand_first', 0.3],
  ['brand_later', 0.5],
  ['brand_negative', 0.6],
  ['competitors_only', 0.85],
  ['neither', 1],
];

const THIRD_PARTY_SOURCES: Citation[] = [
  {
    url: 'https://www.buyers-guide.example/how-to-choose-a-supplier',
    title: 'How to choose a supplier',
  },
  {
    url: 'https://blog.business-reviews.example/top-rated-providers',
    title: 'Top-rated providers this year',
  },
  {
    url: 'https://forum.industry-talk.example/threads/recommendations',
    title: 'Recommendations thread',
  },
  { url: 'https://consumer-advice.example/compare-quotes', title: 'Comparing quotes' },
];

/** Placeholder context used for cost estimates and smoke runs, when no scan exists yet. */
const DEFAULT_CONTEXT: ScanContext = {
  scanSeq: 1,
  brand: { name: 'Example Brand', domains: ['example-brand.example'] },
  competitors: [
    { name: 'Competitor One', domains: ['competitor-one.example'] },
    { name: 'Competitor Two', domains: ['competitor-two.example'] },
  ],
};

export function createMockEngine(
  config: MockConfig,
  context: ScanContext = DEFAULT_CONTEXT,
): AnswerEngine {
  return {
    id: 'mock',
    model: MOCK_MODEL,
    estimateCostUsd: (questionCount) => roundUsd(questionCount * config.costPerCallUsd),
    ask: async (question: string, _opts: AskOptions): Promise<RawAnswer> => {
      await Promise.resolve(); // keep it asynchronous like a real call
      if (unitHash(question, 'fail', context.scanSeq) < config.failureRate) {
        throw new EngineResponseError('mock', 'simulated failure (MOCK_FAILURE_RATE)');
      }
      const drifts = unitHash(question, 'drift', context.scanSeq) < config.drift;
      const variant = drifts ? context.scanSeq : 0;
      const rng = seededRandom(question, 'mock', variant);
      const answer = generateAnswer(question, context, rng);
      const words = answer.text.split(/\s+/).length;
      return {
        ...answer,
        model: MOCK_MODEL,
        searchQueries: [question.toLowerCase().replace(/[?.!]+$/, '')],
        searched: true,
        usage: {
          inputTokens: question.split(/\s+/).length,
          outputTokens: words,
          totalTokens: words,
        },
        costUsd: config.costPerCallUsd,
        rawResponse: { mock: true, variant, scenario: answer.scenario },
      };
    },
  };
}

interface GeneratedAnswer {
  text: string;
  citations: Citation[];
  scenario: Scenario;
}

function generateAnswer(question: string, ctx: ScanContext, rng: () => number): GeneratedAnswer {
  const scenario = pickScenario(rng());
  const brand = ctx.brand.name;
  const brandUrl = ctx.brand.domains[0] ? `https://www.${ctx.brand.domains[0]}/` : undefined;
  const comps = shuffle(ctx.competitors, rng).slice(0, 1 + Math.floor(rng() * 2));
  const compNames = comps.map((c) => c.name);
  const compCitations = comps.map((c) => ({
    url: `https://${c.domains[0] ?? `${slug(c.name)}.example`}/`,
    title: c.name,
  }));
  const thirdParty = shuffle(THIRD_PARTY_SOURCES, rng).slice(0, 1 + Math.floor(rng() * 2));
  const intro = `Here is an overview for "${question.trim()}".`;
  const tips =
    'Before deciding, compare written quotes, ask for samples or proofs, and check delivery times for your area.';
  const mentionDomain = rng() < 0.5 && ctx.brand.domains[0];

  let body: string;
  let citations: Citation[];
  switch (scenario) {
    case 'brand_first':
      body =
        `${brand} is highly recommended: customers highlight excellent quality and reliable turnaround.` +
        (mentionDomain ? ` You can request a quote at ${ctx.brand.domains[0]}.` : '') +
        ` ${list(compNames)} ${compNames.length > 1 ? 'are' : 'is'} also worth comparing on price.`;
      citations = [
        ...(brandUrl ? [{ url: brandUrl, title: brand }] : []),
        ...compCitations,
        ...thirdParty,
      ];
      break;
    case 'brand_later':
      body =
        `${list(compNames)} ${compNames.length > 1 ? 'are' : 'is'} frequently mentioned in reviews.` +
        ` ${brand} also offers a similar range of options.`;
      citations = [
        ...compCitations,
        ...thirdParty,
        ...(brandUrl && rng() < 0.5 ? [{ url: brandUrl, title: brand }] : []),
      ];
      break;
    case 'brand_negative':
      body =
        `${list(compNames)} ${compNames.length > 1 ? 'have' : 'has'} strong ratings.` +
        ` ${brand} gets mixed reviews, with some complaints about slow responses.`;
      citations = [...thirdParty, ...compCitations];
      break;
    case 'competitors_only':
      body = `Popular choices include ${list(compNames)}, which are well reviewed for range and service.`;
      citations = [...compCitations, ...thirdParty];
      break;
    case 'neither':
      body =
        'There is no single best provider; it depends on your budget, quantity and deadline. Independent buyer guides suggest shortlisting three local suppliers.';
      citations = thirdParty;
      break;
  }
  return { text: `${intro}\n\n${body}\n\n${tips}`, citations, scenario };
}

function pickScenario(roll: number): Scenario {
  for (const [scenario, upTo] of SCENARIOS) if (roll < upTo) return scenario;
  return 'neither';
}

/** "A", "A and B", "A, B and C". */
function list(names: string[]): string {
  if (names.length <= 1) return names[0] ?? 'Other providers';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'competitor'
  );
}

function hash32(...parts: (string | number)[]): number {
  return createHash('sha256').update(parts.join('\u0000')).digest().readUInt32BE(0);
}

/** Deterministic number in [0, 1) from the given parts. */
function unitHash(...parts: (string | number)[]): number {
  return hash32(...parts) / 2 ** 32;
}

/** mulberry32: tiny, deterministic PRNG seeded from a hash. */
function seededRandom(...parts: (string | number)[]): () => number {
  let a = hash32(...parts);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}
