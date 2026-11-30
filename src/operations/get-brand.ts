import { z } from 'zod';
import { BrandDetailOut } from '../schemas/brands.js';
import { Id } from '../schemas/common.js';
import { getBrand } from '../services/brands.js';
import { defineOperation, plural } from './types.js';

export const getBrandOp = defineOperation({
  name: 'get_brand',
  title: 'Get a brand and its competitors',
  description: 'Returns one brand with its aliases, domains and competitors.',
  tag: 'brands',
  mcp: true,
  readOnly: true,
  example: { brandId: '00000000-0000-4000-8000-000000000000' },
  input: z.strictObject({ brandId: Id }),
  output: BrandDetailOut,
  run: (ctx, input) => getBrand(ctx, input.brandId),
  summarize: (out) =>
    `"${out.brand.name}" with ${plural(out.competitors.length, 'competitor')}: ${out.competitors.map((c) => c.name).join(', ') || 'none'}.`,
});
