import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { withTx } from '@/core/db/tx';
import { nextRunAt, parseCron } from '@/core/jobs/cron';
import { claimDueJobs, jobKey, listJobRuns, runDueJobs, scheduleJob } from '@/core/jobs/jobs';
import { alertKey, createNotificationPort, rearmAlert } from '@/core/notifications/notifications';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');

function db() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

function schedule(sqlite: ReturnType<typeof db>['sqlite'], runAt: string, scheduleText: string | null = null, kind = 'digest') {
  return withTx(sqlite, (tx) =>
    scheduleJob(tx, { moduleId: 'warehouse', kind, runAt, schedule: scheduleText }, TS),
  );
}

test('a due job runs once and records start, end, and outcome', () => {
  const { sqlite, cleanup } = db();
  try {
    const created = schedule(sqlite, TS.toISOString());
    assert.equal(created.ok, true);
    let calls = 0;
    const report = runDueJobs(sqlite, {
      now: TS,
      handlers: { [jobKey('warehouse', 'digest')]: () => { calls += 1; } },
    });
    assert.deepEqual(report, { ran: 1, failed: 0 });
    assert.equal(calls, 1);

    const job = sqlite.prepare('SELECT status, last_result FROM core_jobs').get() as { status: string; last_result: string };
    assert.equal(job.status, 'done');
    assert.equal(job.last_result, 'ok');

    const runs = listJobRuns(sqlite, created.ok ? created.data.jobId : '');
    assert.equal(runs.length, 1);
    assert.equal(runs[0].outcome, 'ok');
    assert.ok(runs[0].finished_at);
  } finally {
    cleanup();
  }
});

test('a lease prevents a double claim and an expired lease is reclaimed', () => {
  const { sqlite, cleanup } = db();
  try {
    schedule(sqlite, TS.toISOString());
    assert.equal(claimDueJobs(sqlite, TS, 60_000).length, 1);
    assert.equal(claimDueJobs(sqlite, new Date(TS.getTime() + 1_000), 60_000).length, 0);
    assert.equal(claimDueJobs(sqlite, new Date(TS.getTime() + 61_000), 60_000).length, 1);
  } finally {
    cleanup();
  }
});

test('a failing handler records the error and marks the run failed', () => {
  const { sqlite, cleanup } = db();
  try {
    schedule(sqlite, TS.toISOString());
    const report = runDueJobs(sqlite, {
      now: TS,
      handlers: {
        [jobKey('warehouse', 'digest')]: () => {
          throw new Error('stok gagal dibaca');
        },
      },
    });
    assert.deepEqual(report, { ran: 0, failed: 1 });
    const run = sqlite.prepare('SELECT outcome, error FROM core_job_runs').get() as { outcome: string; error: string };
    assert.equal(run.outcome, 'failed');
    assert.equal(run.error, 'stok gagal dibaca');
    const job = sqlite.prepare('SELECT status, attempts FROM core_jobs').get() as { status: string; attempts: number };
    assert.equal(job.status, 'failed');
    assert.equal(job.attempts, 1);
  } finally {
    cleanup();
  }
});

test('a missing handler fails the job instead of silently succeeding', () => {
  const { sqlite, cleanup } = db();
  try {
    schedule(sqlite, TS.toISOString());
    const report = runDueJobs(sqlite, { now: TS, handlers: {} });
    assert.equal(report.failed, 1);
    const run = sqlite.prepare('SELECT error FROM core_job_runs').get() as { error: string };
    assert.match(run.error, /no handler/);
  } finally {
    cleanup();
  }
});

test('a recurring job re-arms at the next cron minute', () => {
  const { sqlite, cleanup } = db();
  try {
    schedule(sqlite, TS.toISOString(), '* * * * *');
    runDueJobs(sqlite, { now: TS, handlers: { [jobKey('warehouse', 'digest')]: () => undefined } });
    const job = sqlite.prepare('SELECT status, run_at FROM core_jobs').get() as { status: string; run_at: string };
    assert.equal(job.status, 'pending');
    assert.equal(job.run_at, nextRunAt('* * * * *', TS).toISOString());
    assert.equal(job.run_at, '2026-12-10T00:01:00.000Z');
  } finally {
    cleanup();
  }
});

test('the cron parser accepts lists, ranges, steps, and the business timezone', () => {
  const fields = parseCron('0,30 8-17/2 1-7 * 1-5');
  assert.deepEqual([...fields.minute].sort((a, b) => a - b), [0, 30]);
  assert.deepEqual([...fields.hour].sort((a, b) => a - b), [8, 10, 12, 14, 16]);
  assert.throws(() => parseCron('* * *'), /5 fields/);
  assert.throws(() => parseCron('61 * * * *'), /bad cron/);

  const jakarta = nextRunAt('0 8 * * *', new Date('2026-12-10T00:30:00.000Z'), 'Asia/Jakarta');
  assert.equal(jakarta.toISOString(), '2026-12-10T01:00:00.000Z');
});

test('an alert fires once per condition and re-fires after the window or a re-arm', () => {
  const { sqlite, cleanup } = db();
  try {
    const sent: string[] = [];
    let clock = new Date('2026-12-10T00:00:00.000Z');
    const port = createNotificationPort(sqlite, {
      now: () => clock,
      rearmMs: 60 * 60 * 1000,
      deliver: (alert) => sent.push(alertKey(alert)),
    });
    const alert = {
      condition: 'stock_low' as const,
      conditionKey: 'p-1:loc-1',
      title: 'Stok rendah',
      body: 'Kain batik tinggal 2',
    };

    const first = withTx(sqlite, (tx) => port.alert(alert, tx));
    const second = withTx(sqlite, (tx) => port.alert(alert, tx));
    assert.equal(first.ok && first.data.sent, true);
    assert.equal(second.ok && second.data.sent, false);
    assert.equal(sent.length, 1);

    clock = new Date(clock.getTime() + 60 * 60 * 1000);
    const later = withTx(sqlite, (tx) => port.alert(alert, tx));
    assert.equal(later.ok && later.data.sent, true);

    rearmAlert(sqlite, alertKey(alert));
    const again = withTx(sqlite, (tx) => port.alert(alert, tx));
    assert.equal(again.ok && again.data.sent, true);
    assert.equal(sent.length, 3);
  } finally {
    cleanup();
  }
});

test('the worker heartbeat is written and there is no inbox table', () => {
  const { sqlite, cleanup } = db();
  try {
    schedule(sqlite, TS.toISOString());
    runDueJobs(sqlite, { now: TS, handlers: { [jobKey('warehouse', 'digest')]: () => undefined } });
    const beat = sqlite.prepare('SELECT last_seen_at FROM core_worker_heartbeat').get() as { last_seen_at: string };
    assert.equal(beat.last_seen_at, TS.toISOString());

    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    assert.equal(tables.some((name) => name.includes('inbox')), false);
  } finally {
    cleanup();
  }
});
