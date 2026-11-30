import { z } from 'zod';
import { Id } from '../schemas/common.js';
import { ScanStatusOut } from '../schemas/scans.js';
import { getScanStatus } from '../services/scans.js';
import { defineOperation } from './types.js';

export const getScanStatusOp = defineOperation({
  name: 'get_scan_status',
  title: 'Get a scan’s status',
  description:
    'Returns a scan’s status and progress. queued/running = not finished yet (poll again in a few seconds). completed = every question answered; partial = some answers failed or were skipped; failed = none succeeded. stopReason "cost_cap" means the scan stopped because actual spend reached MAX_SCAN_COST_USD.',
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
    const parts = [`Scan #${out.seq} ${out.status}: ${done}/${p.expectedAnswers} done`];
    if (p.failed > 0) parts.push(`${p.failed} failed`);
    if (p.skipped > 0) parts.push(`${p.skipped} skipped at the cost cap`);
    if (out.actualCostUsd !== null) parts.push(`cost $${out.actualCostUsd.toFixed(2)}`);
    return `${parts.join(', ')}.`;
  },
});
