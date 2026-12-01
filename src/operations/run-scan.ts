import { mockPrefix } from '../schemas/common.js';
import { ScanRequestInput, StartedScanOut } from '../schemas/scans.js';
import { runScan } from '../services/scans.js';
import { defineOperation } from './types.js';

export const runScanOp = defineOperation({
  name: 'run_scan',
  title: 'Start a scan',
  description:
    'Starts a scan: asks the brand’s active questions (or questionIds) on the chosen engines (default: all available) with web search on. Returns a scanId at once; the scan runs in the background, so poll get_scan_status until status is completed, partial or failed, then call get_metrics. Refuses with "cost_cap_exceeded" when the estimate is above the server’s per-scan cost limit, set by the operator; the error details hold the estimate. A scan on the mock engine (isMock: true) produces made-up test data, never real results.',
  tag: 'scans',
  mcp: true,
  readOnly: false,
  openWorld: true,
  example: { brandId: '00000000-0000-4000-8000-000000000000' },
  input: ScanRequestInput,
  output: StartedScanOut,
  run: (ctx, input, meta) => runScan(ctx, { ...input, triggeredBy: meta.via }),
  summarize: (out) =>
    `${mockPrefix(out.isMock)}Scan #${out.seq} queued (${out.scanId}), estimated $${out.estimate.totalUsd.toFixed(2)}. Poll get_scan_status.`,
});
