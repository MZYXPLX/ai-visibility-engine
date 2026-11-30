/**
 * Prices, default models and cost-estimate assumptions, loaded from config/pricing.json (or
 * PRICING_FILE). Keeping them in a reviewed JSON file means a price change or a new model is a
 * config edit, not a code change.
 *
 * Two kinds of cost:
 *  - estimate: before a scan, from the per-question assumptions in the file (used by the cost cap)
 *  - actual: after each call, from the token usage and search count the provider reports
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const modelPriceSchema = z.object({
  inputPerMTokUsd: z.number().nonnegative(),
  outputPerMTokUsd: z.number().nonnegative(),
});

const enginePricingSchema = z.object({
  source: z.string().url(),
  defaultModel: z.string().min(1),
  /** Price of one web search / grounding query / search tool invocation. */
  searchCallUsd: z.number().nonnegative(),
  models: z.record(z.string(), modelPriceSchema),
  estimate: z.object({
    inputTokensPerQuestion: z.number().int().nonnegative(),
    outputTokensPerQuestion: z.number().int().nonnegative(),
    searchesPerQuestion: z.number().nonnegative(),
  }),
});

export const pricingFileSchema = z.object({
  asOf: z.string(),
  engines: z.object({
    openai: enginePricingSchema,
    gemini: enginePricingSchema,
    perplexity: enginePricingSchema,
  }),
  extraction: z.object({
    defaultModels: z.object({ openai: z.string().min(1), gemini: z.string().min(1) }),
    estimate: z.object({
      inputTokensPerAnswer: z.number().int().nonnegative(),
      outputTokensPerAnswer: z.number().int().nonnegative(),
    }),
  }),
});

export type PricingFile = z.infer<typeof pricingFileSchema>;
export type EnginePricing = z.infer<typeof enginePricingSchema>;
export type ModelPrice = z.infer<typeof modelPriceSchema>;
export type PricedEngineId = keyof PricingFile['engines'];

/** config/pricing.json sits two levels above this file in both src/engines/ and dist/engines/. */
export const DEFAULT_PRICING_FILE = fileURLToPath(
  new URL('../../config/pricing.json', import.meta.url),
);

export function loadPricing(path?: string): PricingFile {
  const file = path
    ? isAbsolute(path)
      ? path
      : resolve(process.cwd(), path)
    : DEFAULT_PRICING_FILE;
  const parsed = pricingFileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.success) {
    throw new Error(`Invalid pricing file ${file}: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/** Price for a model, or undefined when the pricing file does not list it. */
export function findModelPrice(engine: EnginePricing, model: string): ModelPrice | undefined {
  return engine.models[model];
}

export function tokenCostUsd(price: ModelPrice, inputTokens: number, outputTokens: number): number {
  return (inputTokens * price.inputPerMTokUsd + outputTokens * price.outputPerMTokUsd) / 1_000_000;
}

/** Estimated cost of asking `questionCount` questions with this engine and model. */
export function estimateQuestionsCostUsd(
  engine: EnginePricing,
  price: ModelPrice,
  questionCount: number,
): number {
  const e = engine.estimate;
  const perQuestion =
    tokenCostUsd(price, e.inputTokensPerQuestion, e.outputTokensPerQuestion) +
    e.searchesPerQuestion * engine.searchCallUsd;
  return roundUsd(perQuestion * questionCount);
}

/** Round to the 6 decimals stored in the database. */
export function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
