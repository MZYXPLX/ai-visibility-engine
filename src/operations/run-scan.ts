import { ScanRequestInput, StartedScanOut } from '../schemas/scans.js';
import { runScan } from '../services/scans.js';
import { defineOperation } from './types.js';

export const runScanOp = defineOperation({
  name: 'run_scan',
  title: 'Start a scan',
  description:
    'Starts a scan: asks the brand’s active questions (or questionIds) on the chosen engines (default: all available) with web search on. Returns a scanId at once; the scan runs in the background, so poll get_scan_status until status is completed, partial or failed, then call get_metrics. Refuses with "cost_cap_exceeded" when the estimate is above MAX_SCAN_COST_USD; the error details hold the estimate.',
  tag: 'scans',
  mcp: true,
  readOnly: false,
  openWorld: true,
  example: { brandId: '00000000-0000-4000-8000-000000000000' },
  input: ScanRequestInput,
  output: StartedScanOut,
  run: (ctx, input, meta) => runScan(ctx, { ...input, triggeredBy: meta.via }),
  summarize: (out) =>
    `Scan #${out.seq} queued (${out.scanId}), estimated $${out.estimate.totalUsd.toFixed(2)}. Poll get_scan_status.`,
});
