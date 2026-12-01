import { z } from 'zod';
import { Id, mockPrefix } from '../schemas/common.js';
import { ScanStatusOut } from '../schemas/scans.js';
import { getScanStatus } from '../services/scans.js';
import { defineOperation } from './types.js';

export const getScanStatusOp = defineOperation({
  name: 'get_scan_status',
  title: 'Get a scan’s status',
  description:
    'Returns a scan’s status and progress. queued/running = not finished yet. completed = every question answered; partial = some answers failed or were skipped; failed = none succeeded. How often to poll: a mock scan finishes within seconds, so poll every 2–5 seconds. With real engines each answer is a web-search call that usually takes 10–60 seconds, and each engine runs a few calls at a time (4 by default), so a 50-question scan on three engines takes roughly 5–15 minutes (an estimate, not yet measured live): poll every 30–60 seconds and watch progress.answered rather than polling in a tight loop. stopReason "cost_cap" means the scan stopped because actual spend reached the server’s per-scan cost limit, set by the operator. isMock: true means made-up test data.',
  tag: 'scans',
  mcp: true,
  readOnly: true,
  example: { scanId: '00000000-0000-4000-8000-000000000002' },
  input: z.strictObject({ scanId: Id }),
  output: ScanStatusOut,
  run: (ctx, input) => getScanStatus(ctx, input.scanId),
  summarize: (out) => {
    const p = out.progress;
    const done = p.answered + p.failed + p.skipped;
    const parts = [
      `${mockPrefix(out.isMock)}Scan #${out.seq} ${out.status}: ${done}/${p.expectedAnswers} done`,
    ];
    if (p.failed > 0) parts.push(`${p.failed} failed`);
    if (p.skipped > 0) parts.push(`${p.skipped} skipped at the cost cap`);
    if (out.actualCostUsd !== null) parts.push(`cost $${out.actualCostUsd.toFixed(2)}`);
    return `${parts.join(', ')}.`;
  },
});
