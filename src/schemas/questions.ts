/** Question schemas. Wording is immutable (D10): there is no update schema on purpose. */
import { z } from 'zod';
import { Id, Timestamp } from './common.js';

export const QuestionInput = z
  .union([
    z.string().trim().min(1).max(1000),
    z.strictObject({
      text: z.string().trim().min(1).max(1000),
      category: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .optional()
        .describe('Grouping for the metrics filter, e.g. "banners". Default "general".'),
      tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
    }),
  ])
  .transform((q) => (typeof q === 'string' ? { text: q } : q))
  .describe('A buyer question as a string, or { text, category, tags }.');

export const QuestionOut = z.object({
  id: Id,
  brandId: Id,
  text: z.string(),
  category: z.string(),
  tags: z.array(z.string()),
  active: z.boolean(),
  createdAt: Timestamp,
  deactivatedAt: Timestamp.nullable(),
});

export const AddQuestionsOut = z.object({
  created: z.array(QuestionOut),
  skipped: z
    .array(
      z.object({
        text: z.string(),
        reason: z.literal('duplicate'),
        existingQuestionId: Id.nullable(),
      }),
    )
    .describe('Questions not added because the same wording is already active (or repeated).'),
});
