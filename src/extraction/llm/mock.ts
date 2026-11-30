/**
 * Mock judge for tests and keyless runs (EXTRACTOR_PROVIDER=mock). Deterministic, free, and
 * shaped like a real judge: it keeps the detection order and scores tone from simple cue words
 * (the same cues the mock answer engine writes), so the whole pipeline runs with no keys.
 */
import { namePattern } from '../detect.js';
import type { Judge, JudgeInput, JudgeResult, JudgeVerdict } from './types.js';

export const MOCK_JUDGE_MODEL = 'mock-judge-1';

const NEGATIVE_CUES = /\b(mixed reviews|complaints?|slow|avoid|poor|disappointing)\b/i;
const POSITIVE_CUES = /\b(highly recommended|excellent|reliable|best|top choice|great)\b/i;

/** Tone of the sentences that name the brand. */
export function mockVerdict(input: JudgeInput): JudgeVerdict {
  const names = [input.brand.name, ...input.brand.aliases].filter((n) => n.trim());
  const sentences = input.answerText.split(/(?<=[.!?])\s+/);
  const brandSentences = sentences.filter((s) =>
    names.some((n) => {
      const re = namePattern(n);
      return re.test(s);
    }),
  );
  const brandMentioned = brandSentences.length > 0;
  let brandSentiment: JudgeVerdict['brandSentiment'] = 'not_mentioned';
  if (brandMentioned) {
    const text = brandSentences.join(' ');
    brandSentiment = NEGATIVE_CUES.test(text)
      ? 'negative'
      : POSITIVE_CUES.test(text)
        ? 'positive'
        : 'neutral';
  }
  return {
    brandMentioned,
    brandSentiment,
    recommendationOrder: input.entities.map((e) => e.label),
  };
}

export function createMockJudge(): Judge {
  return {
    provider: 'mock',
    model: MOCK_JUDGE_MODEL,
    estimateCostUsd: () => 0,
    judge: (input): Promise<JudgeResult> =>
      Promise.resolve({ verdict: mockVerdict(input), costUsd: 0 }),
  };
}
