import { z } from 'zod';
import { BoolInput, Id } from '../schemas/common.js';
import { QuestionOut } from '../schemas/questions.js';
import { listQuestions } from '../services/questions.js';
import { defineOperation, plural } from './types.js';

export const listQuestionsOp = defineOperation({
  name: 'list_questions',
  title: 'List a brand’s questions',
  description:
    'Lists a brand’s buyer questions, active ones by default. Use active "all" to include deactivated questions (kept for history).',
  tag: 'questions',
  mcp: true,
  readOnly: true,
  example: { brandId: '00000000-0000-4000-8000-000000000000', category: 'banners' },
  input: z.strictObject({
    brandId: Id,
    active: z
      .union([BoolInput, z.literal('all')])
      .optional()
      .describe('true (default) = active only, false = deactivated only, "all" = both'),
    category: z.string().trim().min(1).max(100).optional(),
  }),
  output: z.object({ questions: z.array(QuestionOut) }),
  run: async (ctx, input) => ({
    questions: await listQuestions(ctx, input.brandId, {
      active: input.active,
      category: input.category,
    }),
  }),
  summarize: (out) => `${plural(out.questions.length, 'question')}.`,
});
