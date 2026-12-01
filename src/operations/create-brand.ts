import { z } from 'zod';
import { AliasInput, BrandDetailOut, CompetitorInput } from '../schemas/brands.js';
import { createBrandWithCompetitors } from '../services/brands.js';
import { defineOperation, plural } from './types.js';

export const createBrandOp = defineOperation({
  name: 'create_brand',
  title: 'Create a brand',
  description:
    'Creates a brand to track, optionally with its competitors, in one step (all or nothing; add more later with add_competitors). Domains are the websites the brand owns; they decide whether the brand is "cited". Aliases are other names it is known by; avoid generic single words. Fails with "conflict" if a brand with the same name exists (the error includes its brandId).',
  tag: 'brands',
  mcp: true,
  readOnly: false,
  example: {
    name: 'Vivid Ads',
    domains: ['vividads.com.au'],
    country: 'AU',
    competitors: [{ name: 'Competitor One', domains: ['competitor-one.example'] }],
  },
  input: z.strictObject({
    name: z.string().trim().min(1).max(200),
    aliases: z.array(AliasInput).max(20).optional(),
    domains: z.array(z.string().trim().min(1).max(253)).max(20).optional(),
    country: z
      .string()
      .regex(/^[A-Za-z]{2}$/)
      .optional()
      .describe(
        'ISO 3166-1 alpha-2 country, default "AU". Used to localise web search where the engine supports it: OpenAI yes (search location); Perplexity yes, as its docs describe (not yet tested live); Gemini no (it has no location setting), so put the place in the question wording.',
      ),
    language: z
      .string()
      .regex(/^[A-Za-z]{2,3}$/)
      .optional()
      .describe('ISO 639-1 language. Default "en".'),
    competitors: z.array(CompetitorInput).max(50).optional(),
  }),
  output: BrandDetailOut,
  run: (ctx, input) => createBrandWithCompetitors(ctx, input),
  summarize: (out) =>
    `Created brand "${out.brand.name}" (${out.brand.id}) with ${plural(out.competitors.length, 'competitor')}.`,
});
