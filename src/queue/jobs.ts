/**
 * Database-backed job queue (no Redis). Several worker processes can share one database:
 *
 *   claim     UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1): two workers never
 *             get the same job, and neither waits for the other.
 *   lease     a claimed job holds `locked_at`; the worker renews it while the job runs
 *             (heartbeat). A job still "running" with a lock older than the lease belongs to a
 *             crashed worker and is claimed again. Handlers must be safe to re-run (the scan
 *             runner skips answers that already exist).
 *   retry     a failed attempt goes back to `queued` with exponential backoff (run_at), until
 *             max_attempts; then the job is `failed`.
 *
 * All times come from the database clock (now()), so app servers' clocks don't matter.
 */
import { and, asc, eq, inArray, lt, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { jobs, type Job } from '../db/schema.js';

export async function enqueueJob(
  db: Db,
  type: string,
  payload: Record<string, unknown>,
  options: { maxAttempts?: number } = {},
): Promise<Job> {
  const [job] = await db
    .insert(jobs)
    .values({ type, payload, maxAttempts: options.maxAttempts ?? 3 })
    .returning();
  if (!job) throw new Error('insert returned no row');
  return job;
}

/** Claims the next due job (or a crashed worker's job), or returns null when there is none. */
export async function claimJob(db: Db, workerId: string, leaseMs: number): Promise<Job | null> {
  const staleBefore = sql`now() - (${leaseMs} * interval '1 millisecond')`;
  const next = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      or(
        and(eq(jobs.status, 'queued'), lte(jobs.runAt, sql`now()`)),
        and(eq(jobs.status, 'running'), lt(jobs.lockedAt, staleBefore)),
      ),
    )
    .orderBy(asc(jobs.runAt), asc(jobs.createdAt))
    .limit(1)
    .for('update', { skipLocked: true });

  const [job] = await db
    .update(jobs)
    .set({
      status: 'running',
      lockedAt: sql`now()`,
      lockedBy: workerId,
      attempts: sql`${jobs.attempts} + 1`,
      updatedAt: sql`now()`,
    })
    .where(inArray(jobs.id, next))
    .returning();
  return job ?? null;
}

/** Renews the lease. Returns false if this worker no longer holds the job. */
export async function heartbeatJob(db: Db, jobId: string, workerId: string): Promise<boolean> {
  const rows = await db
    .update(jobs)
    .set({ lockedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(jobs.id, jobId), eq(jobs.lockedBy, workerId), eq(jobs.status, 'running')))
    .returning({ id: jobs.id });
  return rows.length > 0;
}

export async function completeJob(db: Db, jobId: string): Promise<void> {
  await db
    .update(jobs)
    .set({ status: 'done', lockedAt: null, lockedBy: null, updatedAt: sql`now()` })
    .where(eq(jobs.id, jobId));
}

/** Backoff before attempt n+1: 5s, 20s, 80s, … capped at 10 minutes. */
export function retryDelayMs(attempts: number): number {
  return Math.min(600_000, 5_000 * 4 ** Math.max(0, attempts - 1));
}

/**
 * Records a failed attempt. Returns `final: true` when no attempts are left (job is `failed`);
 * otherwise the job is queued again after the backoff.
 */
export async function failJob(
  db: Db,
  job: Pick<Job, 'id' | 'attempts' | 'maxAttempts'>,
  error: string,
): Promise<{ final: boolean }> {
  const final = job.attempts >= job.maxAttempts;
  await db
    .update(jobs)
    .set({
      status: final ? 'failed' : 'queued',
      lastError: error.slice(0, 2000),
      lockedAt: null,
      lockedBy: null,
      runAt: final
        ? sql`${jobs.runAt}`
        : sql`now() + (${retryDelayMs(job.attempts)} * interval '1 millisecond')`,
      updatedAt: sql`now()`,
    })
    .where(eq(jobs.id, job.id));
  return { final };
}
