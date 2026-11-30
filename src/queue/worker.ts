/**
 * In-process worker: polls the jobs table, runs one job at a time (a scan already fans out its
 * calls in parallel inside the runner), renews the lease while it runs, and retries failures.
 *
 * Handlers are registered by job type. `onFinalFailure` runs when a job has used all its
 * attempts, e.g. to mark the scan failed.
 */
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { Db } from '../db/client.js';
import type { Job } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { claimJob, completeJob, failJob, heartbeatJob } from './jobs.js';

export interface JobHandler {
  run(job: Job): Promise<void>;
  onFinalFailure?(job: Job, error: string): Promise<void>;
}

export interface WorkerOptions {
  db: Db;
  logger: Logger;
  handlers: Record<string, JobHandler>;
  pollMs: number;
  leaseMs: number;
  workerId?: string | undefined;
}

export interface Worker {
  readonly workerId: string;
  start(): void;
  /** Stops polling and waits for the current job to finish. */
  stop(): Promise<void>;
  /** Claims and runs at most one job. Returns whether a job was run. (Used by tests.) */
  runOnce(): Promise<boolean>;
  /** Runs jobs until none is due. (Used by tests and scripts.) */
  drain(): Promise<number>;
}

export function createWorker(options: WorkerOptions): Worker {
  const { db, logger, handlers, pollMs, leaseMs } = options;
  const workerId = options.workerId ?? `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  let running = false;
  let loop: Promise<void> | null = null;
  let wake: (() => void) | null = null;

  async function runOnce(): Promise<boolean> {
    const job = await claimJob(db, workerId, leaseMs);
    if (!job) return false;
    const log = logger.child({ jobId: job.id, jobType: job.type, attempt: job.attempts });
    const handler = handlers[job.type];

    if (!handler) {
      const { final } = await failJob(db, job, `No handler for job type "${job.type}"`);
      log.error({ final }, 'no handler for job type');
      return true;
    }
    if (job.attempts > job.maxAttempts) {
      // A crashed worker's job that was already on its last attempt.
      const error = 'Job lease expired after the last attempt (worker crashed or was stopped)';
      await failJob(db, job, error);
      await handler.onFinalFailure?.(job, error);
      log.error('job failed: no attempts left');
      return true;
    }

    const heartbeat = setInterval(
      () => {
        heartbeatJob(db, job.id, workerId).catch((err: unknown) =>
          log.warn({ err }, 'job heartbeat failed'),
        );
      },
      Math.max(1_000, Math.floor(leaseMs / 3)),
    );
    try {
      log.info('job started');
      await handler.run(job);
      await completeJob(db, job.id);
      log.info('job done');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const { final } = await failJob(db, job, message);
      log.error({ err, final }, final ? 'job failed: no attempts left' : 'job failed; will retry');
      if (final) await handler.onFinalFailure?.(job, message);
    } finally {
      clearInterval(heartbeat);
    }
    return true;
  }

  async function pollLoop(): Promise<void> {
    while (running) {
      let didWork = false;
      try {
        didWork = await runOnce();
      } catch (err) {
        logger.error({ err }, 'worker poll failed');
      }
      if (!didWork && running) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, pollMs);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = null;
      }
    }
  }

  return {
    workerId,
    start() {
      if (running) return;
      running = true;
      logger.info({ workerId, pollMs, leaseMs }, 'worker started');
      loop = pollLoop();
    },
    async stop() {
      running = false;
      wake?.();
      await loop;
      loop = null;
      logger.info({ workerId }, 'worker stopped');
    },
    runOnce,
    async drain() {
      let n = 0;
      while (await runOnce()) n += 1;
      return n;
    },
  };
}
