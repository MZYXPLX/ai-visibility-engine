/**
 * The LLM layer of extraction ("judge"): a small model reads one answer and returns the
 * recommendation order of the entities deterministic detection already found, plus the tone
 * toward the brand. It never decides what is mentioned or cited (see ../extract.ts).
 */
import { z } from 'zod';
import type { Alias } from '../../db/schema.js';

export const JUDGE_SENTIMENTS = ['positive', 'neutral', 'negative', 'not_mentioned'] as const;

export interface JudgeEntity {
  /** Short label the model answers with ("E1", "E2", …), so names never need to be echoed. */
  label: string;
  name: string;
}

export interface JudgeInput {
  answerText: string;
  brand: { name: string; aliases: readonly Alias[] };
  /** Entities deterministic detection found, in order of first occurrence. */
  entities: JudgeEntity[];
}

/** What the model must return (validated with zod; the JSON Schemas below mirror it). */
export const judgeVerdictSchema = z.object({
  /** The model's own view of whether the brand is in the answer (compared with detection). */
  brandMentioned: z.boolean(),
  brandSentiment: z.enum(JUDGE_SENTIMENTS),
  /** Labels from the entity list, most strongly recommended first. */
  recommendationOrder: z.array(z.string()),
});
export type JudgeVerdict = z.infer<typeof judgeVerdictSchema>;

export interface JudgeResult {
  verdict: JudgeVerdict;
  costUsd: number;
}

export type JudgeProvider = 'openai' | 'gemini' | 'mock';

export interface Judge {
  readonly provider: JudgeProvider;
  readonly model: string;
  judge(input: JudgeInput): Promise<JudgeResult>;
  /** Estimated cost of judging `answerCount` answers, before any call is made. */
  estimateCostUsd(answerCount: number): number;
}

/**
 * JSON Schema for the verdict. OpenAI strict Structured Outputs requires every property in
 * `required` and `additionalProperties: false`; Gemini gets the same schema without
 * `additionalProperties`, which its documented Schema subset does not list.
 */
export const JUDGE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    brandMentioned: {
      type: 'boolean',
      description: 'True if the answer mentions the brand (by name, alias or website).',
    },
    brandSentiment: {
      type: 'string',
      enum: [...JUDGE_SENTIMENTS],
      description: 'Tone of the answer toward the brand; not_mentioned if the brand is absent.',
    },
    recommendationOrder: {
      type: 'array',
      items: { type: 'string' },
      description: 'Entity labels (E1, E2, …), most strongly recommended first.',
    },
  },
  required: ['brandMentioned', 'brandSentiment', 'recommendationOrder'],
  additionalProperties: false,
} as const;

export function geminiJudgeSchema() {
  const { additionalProperties: _omit, ...schema } = JUDGE_JSON_SCHEMA;
  return schema;
}
