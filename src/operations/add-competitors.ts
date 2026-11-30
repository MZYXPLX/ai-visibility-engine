import { z } from 'zod';
import { CompetitorInput, CompetitorOut } from '../schemas/brands.js';
import { Id } from '../schemas/common.js';
import { addCompetitors } from '../services/brands.js';
import { defineOperation, plural } from './types.js';

export const addCompetitorsOp = defineOperation({
  name: 'add_competitors',
  title: 'Add competitors to a brand',
  description:
    'Adds competitors to an existing brand. All or nothing: a name that already exists for the brand fails the whole call with "conflict".',
  tag: 'brands',
  mcp: true,
  readOnly: false,
  example: {
    brandId: '00000000-0000-4000-8000-000000000000',
    competitors: [{ name: 'Competitor Two', domains: ['competitor-two.example'] }],
  },
  input: z.strictObject({
    brandId: Id,
    competitors: z.array(CompetitorInput).min(1).max(50),
  }),
  output: z.object({ competitors: z.array(CompetitorOut) }),
  run: async (ctx, input) => ({
    competitors: await addCompetitors(ctx, input.brandId, input.competitors),
  }),
  summarize: (out) => `Added ${plural(out.competitors.length, 'competitor')}.`,
});
