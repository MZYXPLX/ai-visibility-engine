/** Metrics and cited-sources schemas. Definitions of each metric: docs/metrics.md. */
import { z } from 'zod';
import { scanStatusEnum } from '../db/schema.js';
import { MAX_METRICS_SCANS } from '../services/metrics.js';
import { MAX_SOURCE_DOMAINS, MAX_URLS_PER_DOMAIN } from '../services/sources.js';
import {
  DateInput,
  EngineIdSchema,
  EngineListInput,
  Id,
  intInput,
  IsMock,
  Timestamp,
} from './common.js';

/** Filters shared by get_metrics and get_cited_sources. */
const scanFilters = {
  brandId: Id,
  scanId: Id.optional().describe('One scan. Default: the latest finished scan.'),
  engines: EngineListInput.optional(),
  category: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe('Only questions in this category'),
};

export const MetricsInput = z.strictObject({
  ...scanFilters,
  from: DateInput.optional().describe('Only scans created at or after this time'),
  to: DateInput.optional().describe('Only scans created at or before this time'),
  limit: intInput(1, MAX_METRICS_SCANS)
    .optional()
    .describe(`How many scans, newest first (default 1, 1–${MAX_METRICS_SCANS})`),
  topDomains: intInput(1, 100)
    .optional()
    .describe('Top cited domains per scan (default 10, 1–100)'),
});

const Rate = z.number().min(0).max(1).nullable();
const Position = z.number().nullable();

export const ScanMetricsOut = z.object({
  answers: z.object({
    total: z.int(),
    analysed: z.int().describe('Succeeded and extracted: the denominator of every rate'),
    errored: z.int(),
    skipped: z.int().describe('Not asked because the scan stopped at the cost cap'),
    notExtracted: z.int(),
    notSearched: z.int(),
  }),
  mentionRate: Rate.describe('Share of analysed answers that mention the brand'),
  averagePosition: Position.describe(
    "Average of the brand's position in the answers that mention it. Position = rank among the tracked brands (the brand and its competitors) mentioned in that answer, 1 = named first. Lower is better; untracked businesses are ignored.",
  ),
  citationRate: Rate.describe("Share of analysed answers citing one of the brand's own domains"),
  shareOfVoice: z
    .object({
      sumOfAnswerCounts: z
        .int()
        .describe(
          'Sum of the answers counts below (brand + every competitor): the denominator of each share. An answer naming two tracked brands counts once for each.',
        ),
      brand: z.object({
        answers: z.int().describe('Analysed answers that mention the brand'),
        share: Rate,
      }),
      competitors: z.array(
        z.object({ competitorId: Id, name: z.string(), answers: z.int(), share: Rate }),
      ),
    })
    .describe(
      'Counts answers that mention each tracked brand, not raw mentions: a brand named five times in one answer counts once. share = answers / sumOfAnswerCounts.',
    ),
  topCitedDomains: z.array(
    z.object({
      domain: z.string(),
      answers: z.int(),
      owner: z.enum(['brand', 'competitor']).nullable(),
      competitorId: Id.nullable(),
    }),
  ),
  sentiment: z
    .object({
      positive: z.int(),
      neutral: z.int(),
      negative: z.int(),
      not_mentioned: z.int(),
      not_scored: z.int(),
    })
    .describe('Analysed answers by tone toward the brand; not_scored = mentioned, tone unknown'),
  byEngine: z.array(
    z.object({
      engine: EngineIdSchema,
      analysed: z.int(),
      mentionRate: Rate,
      averagePosition: Position,
      citationRate: Rate,
    }),
  ),
});

export const MetricsOut = z.object({
  brandId: Id,
  isMock: IsMock,
  scans: z.array(
    z.object({
      scanId: Id,
      seq: z.int(),
      status: z.enum(scanStatusEnum.enumValues),
      engines: z.array(EngineIdSchema),
      isMock: IsMock,
      createdAt: Timestamp,
      finishedAt: Timestamp.nullable(),
      metrics: ScanMetricsOut,
      change: z
        .object({
          previousScanId: Id,
          previousSeq: z.int(),
          comparable: z.object({ sameQuestions: z.boolean(), sameEngines: z.boolean() }),
          delta: z.object({
            mentionRate: z.number().nullable(),
            averagePosition: z.number().nullable(),
            citationRate: z.number().nullable(),
            shareOfVoice: z.number().nullable(),
          }),
        })
        .nullable()
        .describe("Change vs the brand's previous finished scan; null for the first one"),
    }),
  ),
});

export const CitedSourcesInput = z.strictObject({
  ...scanFilters,
  domain: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .optional()
    .describe('Only this domain (e.g. "competitor-one.example"), to list all its URLs'),
  limit: intInput(1, MAX_SOURCE_DOMAINS)
    .optional()
    .describe(`How many domains (default 20, 1–${MAX_SOURCE_DOMAINS})`),
  urlsPerDomain: intInput(1, MAX_URLS_PER_DOMAIN)
    .optional()
    .describe(`URLs listed per domain (default 5, 1–${MAX_URLS_PER_DOMAIN})`),
});

export const CitedSourcesOut = z.object({
  brandId: Id,
  isMock: IsMock,
  scan: z
    .object({
      scanId: Id,
      seq: z.int(),
      status: z.enum(scanStatusEnum.enumValues),
      createdAt: Timestamp,
    })
    .nullable()
    .describe('null when the brand has no finished scan yet'),
  analysedAnswers: z.int(),
  unknownDomainCitations: z
    .int()
    .describe('Citations whose source domain the engine did not reveal (some Gemini sources)'),
  totalDomains: z.int(),
  domains: z.array(
    z.object({
      domain: z.string(),
      owner: z.enum(['brand', 'competitor']).nullable(),
      competitorId: Id.nullable(),
      answers: z.int().describe('Analysed answers citing this domain'),
      urlCount: z.int(),
      urls: z.array(
        z.object({
          url: z.string(),
          title: z.string().nullable(),
          answers: z.int(),
          engines: z.array(EngineIdSchema),
        }),
      ),
    }),
  ),
});
