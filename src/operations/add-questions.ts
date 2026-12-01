import { z } from 'zod';
import { Id } from '../schemas/common.js';
import { AddQuestionsOut, QuestionInput } from '../schemas/questions.js';
import { addQuestions } from '../services/questions.js';
import { defineOperation, plural } from './types.js';

export const addQuestionsOp = defineOperation({
  name: 'add_questions',
  title: 'Add buyer questions (bulk)',
  description:
    'Adds buyer questions to a brand, as plain strings or { text, category, tags }. Write them the way a buyer would ask an AI assistant, and include the location ("in Melbourne"): Gemini results are not localised. Keep category names consistent (reuse existing ones; list_questions shows them): get_metrics filters by exact category, so "banners" and "Banners" would be counted separately. Wording already active for the brand is skipped and reported, so resending a list is safe. Wording can never be edited: to change a question, deactivate it and add the new wording.',
  tag: 'questions',
  mcp: true,
  readOnly: false,
  example: {
    brandId: '00000000-0000-4000-8000-000000000000',
    questions: [
      { text: 'Who does the best banner printing in Melbourne?', category: 'banners' },
      'Where can I get corflute signs printed in Brisbane?',
    ],
  },
  input: z.strictObject({
    brandId: Id,
    questions: z.array(QuestionInput).min(1).max(200),
  }),
  output: AddQuestionsOut,
  run: (ctx, input) => addQuestions(ctx, input.brandId, input.questions),
  summarize: (out) =>
    `Added ${plural(out.created.length, 'question')}; skipped ${out.skipped.length} duplicate${out.skipped.length === 1 ? '' : 's'}.`,
});
