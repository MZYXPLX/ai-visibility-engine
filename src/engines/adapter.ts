/** Shared configuration for the real (HTTP) adapters. */
import type { Logger } from '../logger.js';
import type { HttpDeps } from './http.js';
import { findModelPrice, type EnginePricing, type ModelPrice } from './pricing.js';
import type { EngineId } from './types.js';

export interface AdapterConfig {
  apiKey: string;
  model: string;
  pricing: EnginePricing;
  timeoutMs: number;
  maxRetries: number;
  logger?: Logger | undefined;
  /** Injected in tests to stub fetch and skip real sleeps. */
  httpDeps?: HttpDeps | undefined;
}

/** Price for the configured model. Throws when the pricing file does not list it. */
export function requireModelPrice(
  engine: EngineId,
  pricing: EnginePricing,
  model: string,
): ModelPrice {
  const price = findModelPrice(pricing, model);
  if (!price) {
    throw new Error(
      `${engine}: no price for model "${model}" in the pricing file. Add it under engines.${engine}.models (source: ${pricing.source}).`,
    );
  }
  return price;
}

/** Looks like a bare domain, e.g. "uefa.com" or "shop.example.com.au". */
export function looksLikeDomain(value: string | undefined): value is string {
  return (
    !!value && /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(value.trim())
  );
}
