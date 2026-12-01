import { z } from 'zod';
import { EngineIdSchema } from '../schemas/common.js';
import { defineOperation } from './types.js';

export const listEnginesOp = defineOperation({
  name: 'list_engines',
  title: 'List answer engines',
  description:
    'Lists every answer engine the server knows (openai = ChatGPT, gemini, perplexity, mock), whether each one is available on this server, the model it uses, and why it is unavailable (for example "no API key set"). Call this first to know which engines a scan can use. The mock engine makes up answers for testing; never report its results as real.',
  tag: 'scans',
  mcp: true,
  readOnly: true,
  example: {},
  input: z.strictObject({}),
  output: z.object({
    engines: z.array(
      z.object({
        id: EngineIdSchema,
        available: z.boolean(),
        isMock: z.boolean().describe('true for the mock engine: made-up answers, for testing only'),
        model: z.string().describe('Model the engine uses (or would use once enabled)'),
        reason: z.string().nullable().describe('Why it is unavailable; null when available'),
      }),
    ),
  }),
  run: (ctx) => Promise.resolve({ engines: ctx.engines.catalog }),
  summarize: (out) => {
    const available = out.engines.filter((e) => e.available);
    const list = available.map((e) => (e.isMock ? `${e.id} (MOCK, test data only)` : e.id));
    const off = out.engines.filter((e) => !e.available).map((e) => `${e.id}: ${e.reason}`);
    return `Available: ${list.join(', ') || 'none'}.${off.length ? ` Unavailable: ${off.join('; ')}.` : ''}`;
  },
});
