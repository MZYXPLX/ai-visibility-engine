import { readFileSync } from 'node:fs';
import { loadPricing, type PricingFile } from '../../src/engines/pricing.js';

/** Reads test/fixtures/<path> as JSON. */
export function loadFixture(path: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8'),
  ) as unknown;
}

/** The committed config/pricing.json. */
export function testPricing(): PricingFile {
  return loadPricing();
}
