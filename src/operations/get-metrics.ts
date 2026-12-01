import { mockPrefix } from '../schemas/common.js';
import { MetricsInput, MetricsOut } from '../schemas/insights.js';
import { getMetrics } from '../services/metrics.js';
import { defineOperation } from './types.js';

const pct = (v: number | null) => (v === null ? 'n/a' : `${Math.round(v * 100)}%`);

export const getMetricsOp = defineOperation({
  name: 'get_metrics',
  title: 'Get visibility metrics',
  description:
    'Visibility metrics for a brand: mention rate, average position, share of voice vs each competitor, citation rate of its own site, top cited domains, sentiment, a per-engine breakdown, and the change vs the previous scan. Definitions: average position = the brand’s rank among the tracked brands (the brand and its competitors) mentioned in that answer, 1 = named first, averaged over the answers that mention it (lower is better). Share of voice counts answers that mention each tracked brand, not raw mentions (each brand counts at most once per answer). Rates are 0–1 over analysed answers only (failed and skipped calls are excluded and counted). Default: the latest finished scan; use limit (1–100) for a history, or scanId for one scan. Filter by engines and question category. isMock: true means the result includes made-up mock-engine answers.',
  tag: 'insights',
  mcp: true,
  readOnly: true,
  example: { brandId: '00000000-0000-4000-8000-000000000000', engines: ['openai'], limit: 3 },
  input: MetricsInput,
  output: MetricsOut,
  run: (ctx, input) => getMetrics(ctx.db, input),
  summarize: (out) => {
    const latest = out.scans[0];
    if (!latest) return 'No finished scan yet. Run one with run_scan.';
    const prefix = mockPrefix(out.isMock);
    const m = latest.metrics;
    const d = latest.change?.delta.mentionRate;
    const change =
      d === null || d === undefined
        ? ''
        : ` (${d >= 0 ? '+' : ''}${Math.round(d * 100)} pts vs scan #${latest.change?.previousSeq})`;
    return `${prefix}Scan #${latest.seq}: mentioned in ${pct(m.mentionRate)} of ${m.answers.analysed} answers${change}, avg position ${m.averagePosition ?? 'n/a'}, own site cited in ${pct(m.citationRate)}, share of voice ${pct(m.shareOfVoice.brand.share)}.`;
  },
});
