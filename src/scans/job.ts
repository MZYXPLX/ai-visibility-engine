/** Connects the job queue to the scan runner: job type "scan.run", payload { scanId }. */
import type { AppContext } from '../context.js';
import type { JobHandler } from '../queue/worker.js';
import { createWorker, type Worker } from '../queue/worker.js';
import { SCAN_JOB_TYPE } from '../services/scans.js';
import { markScanFailed, runScanJob } from './runner.js';

function scanIdOf(payload: Record<string, unknown>): string {
  const id = payload.scanId;
  if (typeof id !== 'string') throw new Error('scan.run job payload has no scanId');
  return id;
}

export function scanJobHandler(ctx: AppContext): JobHandler {
  return {
    run: (job) => runScanJob(ctx, scanIdOf(job.payload)),
    onFinalFailure: (job, error) => markScanFailed(ctx, scanIdOf(job.payload), error),
  };
}

/** The worker this app runs: today only scan jobs. Register new job types here. */
export function createAppWorker(ctx: AppContext): Worker {
  return createWorker({
    db: ctx.db,
    logger: ctx.logger,
    handlers: { [SCAN_JOB_TYPE]: scanJobHandler(ctx) },
    pollMs: ctx.env.WORKER_POLL_MS,
    leaseMs: ctx.env.JOB_LEASE_MS,
  });
}
