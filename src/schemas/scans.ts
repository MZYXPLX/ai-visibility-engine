/** Scan schemas: cost estimate, started scan, scan status. */
import { z } from 'zod';
import { scanStatusEnum, triggeredByEnum } from '../db/schema.js';
import { EngineIdSchema, EngineListInput, Id, IsMock, Timestamp, UsdAmount } from './common.js';

/** What to scan. Shared by estimate_scan_cost and run_scan, so the two always agree. */
export const ScanRequestInput = z.strictObject({
  brandId: Id,
  engines: EngineListInput.optional(),
  questionIds: z
    .array(Id)
    .min(1)
    .max(1000)
    .optional()
    .describe('Active questions to ask. Default: every active question of the brand.'),
});

const AnswerCostLine = z.object({
  kind: z.literal('answers'),
  engine: EngineIdSchema,
  model: z.string(),
  units: z.int().describe('Questions asked on this engine'),
  unitCostUsd: UsdAmount,
  costUsd: UsdAmount,
});

const ExtractionCostLine = z.object({
  kind: z.literal('extraction'),
  provider: z.enum(['openai', 'gemini', 'mock', 'deterministic']),
  model: z.string().nullable(),
  units: z.int().describe('Answers to extract (questions × engines)'),
  unitCostUsd: UsdAmount,
  costUsd: UsdAmount,
});

export const ScanEstimateOut = z.object({
  brandId: Id,
  engines: z.array(EngineIdSchema),
  questionCount: z.int(),
  lines: z
    .array(z.discriminatedUnion('kind', [AnswerCostLine, ExtractionCostLine]))
    .describe('One line per engine, then one line for extraction.'),
  totalUsd: UsdAmount,
  maxScanCostUsd: UsdAmount.describe("The server's per-scan cost limit, set by the operator"),
  withinCap: z
    .boolean()
    .describe(
      "false means run_scan will refuse this scan: it is above the server's per-scan cost limit.",
    ),
  enginesNotRunning: z
    .array(z.object({ id: EngineIdSchema, reason: z.string() }))
    .describe(
      'Every engine that will not run in this scan, and why: unavailable on this server (for example no API key set) or available but not requested.',
    ),
  isMock: IsMock,
  basis: z.string(),
});

export const StartedScanOut = z.object({
  scanId: Id,
  seq: z.int(),
  status: z.literal('queued'),
  isMock: IsMock,
  estimate: ScanEstimateOut,
});

export const ScanStatusOut = z.object({
  scanId: Id,
  brandId: Id,
  seq: z.int(),
  status: z
    .enum(scanStatusEnum.enumValues)
    .describe(
      'queued → running → completed (all answered) | partial (some failed or skipped) | failed (none answered)',
    ),
  stopReason: z
    .enum(['cost_cap'])
    .nullable()
    .describe(
      '"cost_cap" when the scan stopped because actual spend reached the server\'s per-scan cost limit; the calls not made are in progress.skipped.',
    ),
  engines: z.array(EngineIdSchema),
  isMock: IsMock,
  questionCount: z.int(),
  progress: z.object({
    expectedAnswers: z.int().describe('questions × engines'),
    answered: z.int(),
    failed: z.int(),
    skipped: z.int().describe('Calls not made because the scan stopped at the cost cap'),
  }),
  estimatedCostUsd: UsdAmount,
  actualCostUsd: UsdAmount.nullable().describe('Set when the scan finishes'),
  error: z.string().nullable(),
  triggeredBy: z.enum(triggeredByEnum.enumValues),
  createdAt: Timestamp,
  startedAt: Timestamp.nullable(),
  finishedAt: Timestamp.nullable(),
});
