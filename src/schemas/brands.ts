/** Brand and competitor schemas. */
import { z } from 'zod';
import { scanStatusEnum } from '../db/schema.js';
import { Id, Timestamp } from './common.js';

/**
 * An alias as a plain string ("Vivid Ads Australia") or an object. `caseSensitive: true` makes
 * a short alias that is also an everyday word match only its exact capitalisation (D46).
 */
export const AliasInput = z
  .union([
    z.string().trim().min(1).max(200),
    z.strictObject({
      value: z.string().trim().min(1).max(200),
      caseSensitive: z.boolean().optional(),
    }),
  ])
  .transform((a) => (typeof a === 'string' ? { value: a } : a))
  .describe(
    'Another name the business is known by, as a string or { value, caseSensitive }. Avoid generic single words.',
  );

const DomainInput = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .describe('A website the business owns, e.g. "vividads.com.au" (a full URL is fine).');

export const CompetitorInput = z.strictObject({
  name: z.string().trim().min(1).max(200),
  aliases: z.array(AliasInput).max(20).optional(),
  domains: z.array(DomainInput).max(20).optional(),
});

export const AliasOut = z.object({ value: z.string(), caseSensitive: z.boolean().optional() });

export const BrandOut = z.object({
  id: Id,
  name: z.string(),
  aliases: z.array(AliasOut),
  domains: z.array(z.string()),
  country: z.string(),
  language: z.string(),
  createdAt: Timestamp,
});

export const CompetitorOut = z.object({
  id: Id,
  brandId: Id,
  name: z.string(),
  aliases: z.array(AliasOut),
  domains: z.array(z.string()),
  createdAt: Timestamp,
});

export const BrandDetailOut = z.object({
  brand: BrandOut,
  competitors: z.array(CompetitorOut),
});

export const BrandSummaryOut = BrandOut.extend({
  competitorCount: z.int(),
  activeQuestionCount: z.int(),
  latestScan: z
    .object({
      id: Id,
      seq: z.int(),
      status: z.enum(scanStatusEnum.enumValues),
      createdAt: Timestamp,
      finishedAt: Timestamp.nullable(),
    })
    .nullable(),
});
