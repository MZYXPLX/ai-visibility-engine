/**
 * Building blocks shared by every operation schema (src/schemas/*). These zod schemas validate
 * REST and MCP input, serialise REST output and generate the OpenAPI spec, so the three can never
 * drift apart.
 *
 * Input conventions (so the same schema works for a JSON body, a query string and an MCP call):
 *   - Lists of engines accept a JSON array or a comma-separated string ("openai,gemini").
 *   - Booleans and numbers accept their JSON type or a string ("true", "10").
 *   - Dates accept ISO 8601 ("2026-12-01" or "2026-12-01T09:00:00+10:00").
 *   - Unknown keys are rejected, so a typo is an error instead of being silently ignored.
 * Output timestamps are ISO 8601 strings in JSON.
 */
import { z } from 'zod';
import { ENGINE_IDS } from '../config/env.js';

export const Id = z.uuid();

export const EngineIdSchema = z
  .enum(ENGINE_IDS)
  .describe('Answer engine: openai (ChatGPT), gemini, perplexity, or mock (no key, for testing).');

/** Engines as a JSON array or a comma-separated string. At least one. */
export const EngineListInput = z
  .union([z.array(EngineIdSchema), z.string()])
  .transform((v) => (typeof v === 'string' ? v.split(',') : v).map((s) => s.trim()).filter(Boolean))
  .pipe(z.array(EngineIdSchema).min(1))
  .describe('Engines, as an array or comma-separated ("openai,gemini"). Default: all available.');

/** A boolean given as JSON or as "true"/"false" in a query string. */
export const BoolInput = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((v) => v === true || v === 'true');

/** An integer given as JSON or as a query-string value. */
export const intInput = (min: number, max: number) =>
  z
    // Bounds on the input side too, so the JSON Schema agents see (MCP, OpenAPI) states them.
    .union([z.int().min(min).max(max), z.string().regex(/^\d+$/)])
    .transform(Number)
    .pipe(z.int().min(min).max(max));

/** ISO 8601 date or date-time. */
export const DateInput = z
  .union([z.iso.datetime({ offset: true }), z.iso.date()])
  .transform((v) => new Date(v))
  .describe('ISO 8601 date or date-time, e.g. "2026-12-01" or "2026-12-01T09:00:00+10:00".');

/** Output timestamps: Date in code, ISO 8601 string in JSON (format date-time in OpenAPI). */
export const Timestamp = z.date();

export const UsdAmount = z.number().describe('US dollars');

/**
 * Mock labelling (D65): set on every scan, estimate, metrics and sources result. The one-line
 * summaries of such results start with MOCK_PREFIX, so mock data never reads like real results.
 */
export const IsMock = z
  .boolean()
  .describe(
    'true when the result includes answers from the mock engine, which are made up for testing. Never report mock results as real visibility data.',
  );
export const MOCK_PREFIX = 'MOCK DATA: ';
export const mockPrefix = (isMock: boolean) => (isMock ? MOCK_PREFIX : '');

/** The one error shape every REST error uses. MCP tool errors carry the same code and message. */
export const ErrorBody = z.object({
  error: z.object({
    code: z
      .string()
      .describe(
        'not_found | conflict | validation_error | cost_cap_exceeded | no_engines_available | unauthorized | internal_error',
      ),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
