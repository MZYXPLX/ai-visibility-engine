import { z } from 'zod';
import { BrandSummaryOut } from '../schemas/brands.js';
import { listBrands } from '../services/brands.js';
import { defineOperation, plural } from './types.js';

export const listBrandsOp = defineOperation({
  name: 'list_brands',
  title: 'List brands',
  description:
    'Lists every brand the engine tracks, with its competitor and active-question counts and its latest scan. Start here to find a brandId.',
  tag: 'brands',
  mcp: true,
  readOnly: true,
  example: {},
  input: z.strictObject({}),
  output: z.object({ brands: z.array(BrandSummaryOut) }),
  async run(ctx) {
    const rows = await listBrands(ctx);
    return {
      brands: rows.map((r) => ({
        ...r.brand,
        competitorCount: r.competitorCount,
        activeQuestionCount: r.activeQuestionCount,
        latestScan: r.latestScan,
      })),
    };
  },
  summarize: (out) =>
    out.brands.length === 0
      ? 'No brands yet. Create one with create_brand.'
      : `${plural(out.brands.length, 'brand')}: ${out.brands.map((b) => b.name).join(', ')}`,
});
