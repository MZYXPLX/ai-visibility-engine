import { ScanEstimateOut, ScanRequestInput } from '../schemas/scans.js';
import { estimateScanCost } from '../services/scans.js';
import { defineOperation, plural } from './types.js';

export const estimateScanCostOp = defineOperation({
  name: 'estimate_scan_cost',
  title: 'Estimate a scan’s cost',
  description:
    'Estimates what a scan would cost before running it: one line per engine plus one for extraction, the total, and whether it fits MAX_SCAN_COST_USD (withinCap). Call this before run_scan. Takes the same input as run_scan. Makes no AI calls.',
  tag: 'scans',
  mcp: true,
  readOnly: true,
  example: { brandId: '00000000-0000-4000-8000-000000000000', engines: ['openai', 'perplexity'] },
  input: ScanRequestInput,
  output: ScanEstimateOut,
  run: (ctx, input) => estimateScanCost(ctx, input),
  summarize: (out) =>
    `${plural(out.questionCount, 'question')} × ${plural(out.engines.length, 'engine')} ≈ $${out.totalUsd.toFixed(2)} (cap $${out.maxScanCostUsd.toFixed(2)}): ${out.withinCap ? 'within the cap' : 'ABOVE the cap, run_scan would refuse'}.`,
});
