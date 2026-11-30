import { z } from 'zod';
import { Id } from '../schemas/common.js';
import { QuestionOut } from '../schemas/questions.js';
import { deactivateQuestion } from '../services/questions.js';
import { defineOperation } from './types.js';

export const deactivateQuestionOp = defineOperation({
  name: 'deactivate_question',
  title: 'Deactivate a question',
  description:
    'Stops asking a question in future scans. It is never deleted: past scans and their metrics keep it. Calling it again is harmless.',
  tag: 'questions',
  mcp: true,
  readOnly: false,
  example: {
    brandId: '00000000-0000-4000-8000-000000000000',
    questionId: '00000000-0000-4000-8000-000000000001',
  },
  input: z.strictObject({ brandId: Id, questionId: Id }),
  output: z.object({ question: QuestionOut }),
  run: async (ctx, input) => ({
    question: await deactivateQuestion(ctx, input.brandId, input.questionId),
  }),
  summarize: (out) => `Deactivated "${out.question.text}".`,
});
