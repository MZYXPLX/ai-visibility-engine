import { describe, expect, it } from 'vitest';
import {
  computeMetrics,
  diffMetrics,
  type MetricsAnswerRow,
  type MetricsExtraction,
  type MetricsSubject,
} from '../../src/metrics/compute.js';

const subject: MetricsSubject = {
  brandDomains: ['vividads.com.au'],
  competitors: [
    { id: 'c1', name: 'Competitor One', domains: ['competitor-one.example'] },
    { id: 'c2', name: 'Competitor Two', domains: [] },
  ],
};

function ex(overrides: Partial<MetricsExtraction> = {}): MetricsExtraction {
  return {
    brandMentioned: false,
    brandPosition: null,
    brandCited: false,
    sentiment: 'not_mentioned',
    competitorsMentioned: [],
    citedDomains: [],
    ...overrides,
  };
}

function row(
  extraction: MetricsExtraction | null,
  more: Partial<MetricsAnswerRow> = {},
): MetricsAnswerRow {
  return { engine: 'openai', error: null, skipReason: null, searched: true, extraction, ...more };
}

// Five answers: 3 analysed on openai, 1 analysed on gemini, 1 failed, 1 not yet extracted.
const rows: MetricsAnswerRow[] = [
  row(
    ex({
      brandMentioned: true,
      brandPosition: 1,
      brandCited: true,
      sentiment: 'positive',
      competitorsMentioned: [{ competitorId: 'c1', position: 2 }],
      citedDomains: ['vividads.com.au', 'reviews.example', 'reviews.example'],
    }),
  ),
  row(
    ex({
      brandMentioned: true,
      brandPosition: 3,
      sentiment: null,
      competitorsMentioned: [
        { competitorId: 'c1', position: 1 },
        { competitorId: 'c2', position: 2 },
      ],
      citedDomains: ['competitor-one.example', 'reviews.example'],
    }),
  ),
  row(ex({ citedDomains: ['other.example'] }), { searched: false }),
  row(
    ex({
      brandMentioned: true,
      brandPosition: 2,
      sentiment: 'negative',
      competitorsMentioned: [{ competitorId: 'c1', position: 1 }],
    }),
    { engine: 'gemini' },
  ),
  row(null, { error: 'openai: HTTP 500' }),
  row(null),
];

describe('computeMetrics', () => {
  const m = computeMetrics(rows, subject);

  it('excludes failed and unextracted answers from every denominator', () => {
    expect(m.answers).toEqual({
      total: 6,
      analysed: 4,
      errored: 1,
      skipped: 0,
      notExtracted: 1,
      notSearched: 1,
    });
  });

  it('leaves calls skipped at the cost cap out of every denominator, counted apart from errors', () => {
    const skippedRow = row(null, { skipReason: 'cost_cap', searched: false });
    const withSkips = computeMetrics([...rows, skippedRow, skippedRow], subject);
    expect(withSkips.answers).toEqual({ ...m.answers, total: 8, skipped: 2 });
    expect(withSkips.mentionRate).toBe(m.mentionRate);
    expect(withSkips.citationRate).toBe(m.citationRate);
    expect(withSkips.shareOfVoice).toEqual(m.shareOfVoice);
    expect(withSkips.byEngine).toEqual(m.byEngine);
  });

  it('computes mention rate, average position and citation rate', () => {
    expect(m.mentionRate).toBe(0.75);
    expect(m.averagePosition).toBe(2); // (1 + 3 + 2) / 3
    expect(m.citationRate).toBe(0.25);
  });

  it('counts share of voice per answer, not per occurrence', () => {
    // brand in 3 answers, c1 in 3, c2 in 1 → 7 mentions
    expect(m.shareOfVoice).toEqual({
      sumOfAnswerCounts: 7,
      brand: { answers: 3, share: 0.4286 },
      competitors: [
        { competitorId: 'c1', name: 'Competitor One', answers: 3, share: 0.4286 },
        { competitorId: 'c2', name: 'Competitor Two', answers: 1, share: 0.1429 },
      ],
    });
  });

  it('counts cited domains once per answer and labels owners', () => {
    expect(m.topCitedDomains).toEqual([
      { domain: 'reviews.example', answers: 2, owner: null, competitorId: null },
      { domain: 'competitor-one.example', answers: 1, owner: 'competitor', competitorId: 'c1' },
      { domain: 'other.example', answers: 1, owner: null, competitorId: null },
      { domain: 'vividads.com.au', answers: 1, owner: 'brand', competitorId: null },
    ]);
    expect(computeMetrics(rows, subject, { topDomains: 1 }).topCitedDomains).toHaveLength(1);
  });

  it('keeps unscored sentiment as its own bucket', () => {
    expect(m.sentiment).toEqual({
      positive: 1,
      neutral: 0,
      negative: 1,
      not_mentioned: 1,
      not_scored: 1,
    });
  });

  it('breaks the core rates down by engine', () => {
    expect(m.byEngine).toEqual([
      { engine: 'gemini', analysed: 1, mentionRate: 1, averagePosition: 2, citationRate: 0 },
      {
        engine: 'openai',
        analysed: 3,
        mentionRate: 0.6667,
        averagePosition: 2,
        citationRate: 0.3333,
      },
    ]);
  });

  it('returns nulls, not zeros, when nothing could be analysed', () => {
    const empty = computeMetrics([row(null, { error: 'boom' })], subject);
    expect(empty).toMatchObject({
      mentionRate: null,
      averagePosition: null,
      citationRate: null,
      shareOfVoice: { sumOfAnswerCounts: 0, brand: { answers: 0, share: null } },
    });
  });
});

describe('diffMetrics', () => {
  it('subtracts previous from current and keeps nulls', () => {
    const current = computeMetrics(rows, subject);
    const previous = computeMetrics(rows.slice(2), subject);
    expect(diffMetrics(current, previous)).toEqual({
      mentionRate: 0.25, // 0.75 − 0.5
      averagePosition: 0, // 2 − 2
      citationRate: 0.25, // 0.25 − 0
      shareOfVoice: -0.0714, // 0.4286 − 0.5
    });
    const none = computeMetrics([], subject);
    expect(diffMetrics(current, none).mentionRate).toBeNull();
  });
});
