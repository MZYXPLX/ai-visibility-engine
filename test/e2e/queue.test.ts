import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jobs, scans, type Job } from '../../src/db/schema.js';
import {
  claimJob,
  completeJob,
  enqueueJob,
  failJob,
  heartbeatJob,
  retryDelayMs,
} from '../../src/queue/jobs.js';
import { createWorker } from '../../src/queue/worker.js';
import { markScanFailed } from '../../src/scans/runner.js';
import { createBrand } from '../../src/services/brands.js';
import { addQuestions } from '../../src/services/questions.js';
import { runScan } from '../../src/services/scans.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

const LEASE = 60_000;
let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

async function backdateLock(id: string, ms: number) {
  await t.ctx.db
    .update(jobs)
    .set({ lockedAt: sql`now() - (${ms} * interval '1 millisecond')` })
    .where(eq(jobs.id, id));
}

describe('job queue', () => {
  it('claims each job once, oldest first, and completes it', async () => {
    const a = await enqueueJob(t.ctx.db, 'test', { n: 1 });
    const b = await enqueueJob(t.ctx.db, 'test', { n: 2 });
    const first = await claimJob(t.ctx.db, 'w1', LEASE);
    const second = await claimJob(t.ctx.db, 'w2', LEASE);
    expect([first?.id, second?.id]).toEqual([a.id, b.id]);
    expect(first).toMatchObject({ status: 'running', attempts: 1, lockedBy: 'w1' });
    expect(await claimJob(t.ctx.db, 'w3', LEASE)).toBeNull();
    await completeJob(t.ctx.db, a.id);
    const [row] = await t.ctx.db.select().from(jobs).where(eq(jobs.id, a.id));
    expect(row).toMatchObject({ status: 'done', lockedBy: null });
  });

  it('requeues a failed attempt with backoff, then fails it for good', async () => {
    await enqueueJob(t.ctx.db, 'test', {}, { maxAttempts: 2 });
    const job = (await claimJob(t.ctx.db, 'w1', LEASE))!;
    expect(await failJob(t.ctx.db, job, 'boom')).toEqual({ final: false });
    // Not due yet (5 s backoff).
    expect(await claimJob(t.ctx.db, 'w1', LEASE)).toBeNull();
    await t.ctx.db
      .update(jobs)
      .set({ runAt: sql`now()` })
      .where(eq(jobs.id, job.id));
    const retry = (await claimJob(t.ctx.db, 'w1', LEASE))!;
    expect(retry.attempts).toBe(2);
    expect(await failJob(t.ctx.db, retry, 'boom again')).toEqual({ final: true });
    const [row] = await t.ctx.db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(row).toMatchObject({ status: 'failed', lastError: 'boom again' });
    expect([1, 2, 3, 10].map(retryDelayMs)).toEqual([5_000, 20_000, 80_000, 600_000]);
  });

  it("re-claims a crashed worker's job after the lease, and heartbeats keep it", async () => {
    const job = await enqueueJob(t.ctx.db, 'test', {});
    await claimJob(t.ctx.db, 'w1', LEASE);
    expect(await claimJob(t.ctx.db, 'w2', LEASE)).toBeNull();

    await backdateLock(job.id, LEASE + 1_000);
    expect(await heartbeatJob(t.ctx.db, job.id, 'w1')).toBe(true); // w1 is alive after all
    expect(await claimJob(t.ctx.db, 'w2', LEASE)).toBeNull();

    await backdateLock(job.id, LEASE + 1_000); // now w1 really died
    const reclaimed = await claimJob(t.ctx.db, 'w2', LEASE);
    expect(reclaimed).toMatchObject({ id: job.id, lockedBy: 'w2', attempts: 2 });
    expect(await heartbeatJob(t.ctx.db, job.id, 'w1')).toBe(false);
  });
});

describe('worker', () => {
  it('retries a failing handler and reports the final failure', async () => {
    const calls: string[] = [];
    const finalFailures: string[] = [];
    const worker = createWorker({
      db: t.ctx.db,
      logger: t.ctx.logger,
      pollMs: 10,
      leaseMs: LEASE,
      handlers: {
        flaky: {
          run: (job: Job) => {
            calls.push(`flaky:${job.attempts}`);
            return Promise.reject(new Error('nope'));
          },
          onFinalFailure: (_job, error) => {
            finalFailures.push(error);
            return Promise.resolve();
          },
        },
      },
    });
    const job = await enqueueJob(t.ctx.db, 'flaky', {}, { maxAttempts: 2 });
    expect(await worker.runOnce()).toBe(true);
    await t.ctx.db
      .update(jobs)
      .set({ runAt: sql`now()` })
      .where(eq(jobs.id, job.id));
    expect(await worker.runOnce()).toBe(true);
    expect(calls).toEqual(['flaky:1', 'flaky:2']);
    expect(finalFailures).toEqual(['nope']);
    expect(await worker.runOnce()).toBe(false);
  });

  it('fails a re-claimed job that already used its last attempt, without running it', async () => {
    let ran = false;
    const failures: string[] = [];
    const worker = createWorker({
      db: t.ctx.db,
      logger: t.ctx.logger,
      pollMs: 10,
      leaseMs: LEASE,
      handlers: {
        once: {
          run: () => {
            ran = true;
            return Promise.resolve();
          },
          onFinalFailure: (_job, error) => {
            failures.push(error);
            return Promise.resolve();
          },
        },
      },
    });
    const job = await enqueueJob(t.ctx.db, 'once', {}, { maxAttempts: 1 });
    await claimJob(t.ctx.db, 'crashed-worker', LEASE);
    await backdateLock(job.id, LEASE + 1_000);
    expect(await worker.runOnce()).toBe(true);
    expect(ran).toBe(false);
    expect(failures[0]).toMatch(/lease expired/);
  });

  it('polls in the background until stopped', async () => {
    const done: number[] = [];
    const worker = createWorker({
      db: t.ctx.db,
      logger: t.ctx.logger,
      pollMs: 10,
      leaseMs: LEASE,
      handlers: {
        note: {
          run: (job) => {
            done.push(job.payload.n as number);
            return Promise.resolve();
          },
        },
      },
    });
    worker.start();
    await enqueueJob(t.ctx.db, 'note', { n: 1 });
    await enqueueJob(t.ctx.db, 'note', { n: 2 });
    for (let i = 0; i < 200 && done.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    await worker.stop();
    expect(done).toEqual([1, 2]);
  });

  it('marks the scan failed when its job runs out of attempts', async () => {
    const brand = await createBrand(t.ctx, { name: 'Vivid Ads' });
    await addQuestions(t.ctx, brand.id, [{ text: 'Banners in Perth?' }]);
    const s = await runScan(t.ctx, { brandId: brand.id, triggeredBy: 'api' });
    const events: string[] = [];
    t.ctx.events.on('scan.finished', (e) => events.push(e.status));
    await markScanFailed(t.ctx, s.scanId, 'database unavailable');
    const [row] = await t.ctx.db.select().from(scans).where(eq(scans.id, s.scanId));
    expect(row).toMatchObject({ status: 'failed', error: 'Scan job failed: database unavailable' });
    expect(events).toEqual(['failed']);
  });
});
