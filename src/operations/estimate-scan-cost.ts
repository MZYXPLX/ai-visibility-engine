import { ScanEstimateOut, ScanRequestInput } from '../schemas/scans.js';
import { estimateScanCost } from '../services/scans.js';
import { mockPrefix } from '../schemas/common.js';
import { defineOperation, plural } from './types.js';

export const estimateScanCostOp = defineOperation({
  name: 'estimate_scan_cost',
  title: 'Estimate a scan’s cost',
  description:
    "Estimates what a scan would cost before running it: one line per engine plus one for extraction, the total, and whether it fits the server's per-scan cost limit, set by the operator (withinCap). enginesNotRunning lists every engine that won't run in this scan and why (for example no API key set, or not requested). Call this before run_scan. Takes the same input as run_scan. Makes no AI calls.",
  tag: 'scans',
  mcp: true,
  readOnly: true,
  example: { brandId: '00000000-0000-4000-8000-000000000000', engines: ['openai', 'perplexity'] },
  input: ScanRequestInput,
  output: ScanEstimateOut,
  run: (ctx, input) => estimateScanCost(ctx, input),
  summarize: (out) => {
    const notRunning = out.enginesNotRunning.length
      ? ` Not running: ${out.enginesNotRunning.map((e) => `${e.id}: ${e.reason}`).join('; ')}.`
      : '';
    const fit = out.withinCap ? 'within' : 'ABOVE';
    const refuse = out.withinCap ? '' : ', so run_scan would refuse';
    return `${mockPrefix(out.isMock)}${plural(out.questionCount, 'question')} × ${plural(out.engines.length, 'engine')} (${out.engines.join(', ')}) ≈ $${out.totalUsd.toFixed(2)}, ${fit} the per-scan cost limit of $${out.maxScanCostUsd.toFixed(2)}${refuse}.${notRunning}`;
  },
});
