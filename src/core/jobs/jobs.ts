import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../db/tx';
import type { Tx } from '../ports/tx';
import type { PortResult } from '../ports/result';
import { nextRunAt } from './cron';

export interface JobRow {
  id: string;
  name: string;
  module_id: string;
  kind: string;
  schedule: string | null;
  run_at: string;
  leased_until: string | null;
  attempts: number;
  status: 'pending' | 'leased' | 'done' | 'failed';
  last_run_at: string | null;
  last_result: string | null;
  payload: string;
  created_at: string;
  updated_at: string;
}

export interface JobRunRow {
  id: string;
  job_id: string;
  started_at: string;
  finished_at: string | null;
  outcome: 'running' | 'ok' | 'failed';
  error: string | null;
}

export const LEASE_MS = 60_000;

export function scheduleJob(
  tx: Tx,
  input: {
    moduleId: string;
    kind: string;
    name?: string;
    runAt: string;
    schedule?: string | null;
    payload?: Record<string, unknown>;
  },
  now = new Date(),
): PortResult<{ jobId: string }> {
  const id = randomUUID();
  try {
    tx.sqlite
      .prepare(
        `INSERT INTO core_jobs (id, name, module_id, kind, schedule, run_at, attempts, status, payload, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?, ?)`,
      )
      .run(
        id,
        input.name ?? `${input.moduleId}.${input.kind}`,
        input.moduleId,
        input.kind,
        input.schedule ?? null,
        input.runAt,
        JSON.stringify(input.payload ?? {}),
        now.toISOString(),
        now.toISOString(),
      );
    return { ok: true, data: { jobId: id } };
  } catch (error) {
    return { ok: false, reason: 'conflict', message: error instanceof Error ? error.message : 'job exists' };
  }
}

export function claimDueJobs(sqlite: Database.Database, now = new Date(), leaseMs = LEASE_MS, limit = 20): JobRow[] {
  const iso = now.toISOString();
  const leasedUntil = new Date(now.getTime() + leaseMs).toISOString();
  return sqlite
    .prepare(
      `UPDATE core_jobs SET status = 'leased', leased_until = ?, updated_at = ?
       WHERE id IN (
         SELECT id FROM core_jobs
         WHERE (status = 'pending' AND run_at <= ?)
            OR (status = 'leased' AND leased_until IS NOT NULL AND leased_until <= ?)
         ORDER BY run_at, id
         LIMIT ?
       )
       RETURNING *`,
    )
    .all(leasedUntil, iso, iso, iso, limit) as JobRow[];
}

export interface JobHandlerContext {
  job: JobRow;
  sqlite: Database.Database;
  payload: Record<string, unknown>;
}

export type JobHandler = (context: JobHandlerContext) => unknown;

export function jobKey(moduleId: string, kind: string): string {
  return `${moduleId}:${kind}`;
}

export interface RunReport {
  ran: number;
  failed: number;
}

/**
 * Claims due jobs, writes a run row per job, runs the registered handler, and
 * records start, end, outcome, and error. A recurring job re-arms at its next
 * cron time; a one-shot job is done. A handler throw marks the job failed and
 * does not stop the other claims.
 */
export function runDueJobs(
  sqlite: Database.Database,
  options: {
    now?: Date;
    leaseMs?: number;
    handlers: Record<string, JobHandler>;
    timeZone?: string;
    heartbeat?: boolean;
  },
): RunReport {
  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? 'UTC';
  const jobs = claimDueJobs(sqlite, now, options.leaseMs ?? LEASE_MS);
  const report: RunReport = { ran: 0, failed: 0 };

  if (options.heartbeat !== false) {
    sqlite
      .prepare(
        "INSERT INTO core_worker_heartbeat (id, last_seen_at) VALUES ('worker', ?) ON CONFLICT(id) DO UPDATE SET last_seen_at = excluded.last_seen_at",
      )
      .run(now.toISOString());
  }

  for (const job of jobs) {
    const runId = randomUUID();
    sqlite
      .prepare("INSERT INTO core_job_runs (id, job_id, started_at, outcome) VALUES (?, ?, ?, 'running')")
      .run(runId, job.id, now.toISOString());

    const handler = options.handlers[jobKey(job.module_id, job.kind)];
    try {
      if (!handler) throw new Error(`no handler for ${job.module_id}:${job.kind}`);
      const payload = JSON.parse(job.payload) as Record<string, unknown>;
      handler({ job, sqlite, payload });
      const next =
        job.schedule === null ? null : nextRunAt(job.schedule, now, timeZone).toISOString();
      withTx(sqlite, (tx) => {
        tx.sqlite
          .prepare("UPDATE core_job_runs SET finished_at = ?, outcome = 'ok', error = NULL WHERE id = ?")
          .run(now.toISOString(), runId);
        tx.sqlite
          .prepare(
            "UPDATE core_jobs SET status = ?, run_at = COALESCE(?, run_at), last_run_at = ?, last_result = 'ok', attempts = 0, leased_until = NULL, updated_at = ? WHERE id = ?",
          )
          .run(next === null ? 'done' : 'pending', next, now.toISOString(), now.toISOString(), job.id);
      });
      report.ran += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      withTx(sqlite, (tx) => {
        tx.sqlite
          .prepare("UPDATE core_job_runs SET finished_at = ?, outcome = 'failed', error = ? WHERE id = ?")
          .run(now.toISOString(), message, runId);
        tx.sqlite
          .prepare(
            "UPDATE core_jobs SET status = 'failed', last_run_at = ?, last_result = ?, attempts = attempts + 1, leased_until = NULL, updated_at = ? WHERE id = ?",
          )
          .run(now.toISOString(), message, now.toISOString(), job.id);
      });
      report.failed += 1;
    }
  }

  return report;
}

export function listJobs(sqlite: Database.Database, limit = 100): JobRow[] {
  return sqlite.prepare('SELECT * FROM core_jobs ORDER BY run_at DESC LIMIT ?').all(limit) as JobRow[];
}

export function listJobRuns(sqlite: Database.Database, jobId: string, limit = 20): JobRunRow[] {
  return sqlite
    .prepare('SELECT * FROM core_job_runs WHERE job_id = ? ORDER BY started_at DESC, id DESC LIMIT ?')
    .all(jobId, limit) as JobRunRow[];
}
