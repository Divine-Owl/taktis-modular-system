import type Database from 'better-sqlite3';
import type { EventEnvelope } from '../events/catalog';
import type { OutboxRow } from './outbox';

export const MAX_ATTEMPTS = 5;
export const LEASE_MS = 30_000;

export type Deliver = (envelope: EventEnvelope) => Promise<void>;

export interface DispatchOptions {
  now?: Date;
  maxAttempts?: number;
  leaseMs?: number;
  deliver: Deliver;
  onDeadLetter?: (row: OutboxRow, error: string) => void;
}

export interface DispatchReport {
  delivered: number;
  retried: number;
  dead: number;
}

export function claimDue(sqlite: Database.Database, now = new Date(), leaseMs = LEASE_MS, limit = 20): OutboxRow[] {
  const iso = now.toISOString();
  const leasedUntil = new Date(now.getTime() + leaseMs).toISOString();
  return sqlite
    .prepare(
      `UPDATE core_outbox SET status = 'leased', leased_until = ?, updated_at = ?
       WHERE id IN (
         SELECT id FROM core_outbox
         WHERE (status = 'pending' AND next_attempt_at <= ?)
            OR (status = 'leased' AND leased_until IS NOT NULL AND leased_until <= ?)
         ORDER BY next_attempt_at, id
         LIMIT ?
       )
       RETURNING *`,
    )
    .all(leasedUntil, iso, iso, iso, limit) as OutboxRow[];
}

/** Backoff is 1s, 2s, 4s, 8s for attempts 1 to 4; attempt 5 is dead. */
export function backoffMs(attempts: number): number {
  return 1000 * 2 ** Math.max(0, attempts - 1);
}

export async function dispatchDue(sqlite: Database.Database, options: DispatchOptions): Promise<DispatchReport> {
  const now = options.now ?? new Date();
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const rows = claimDue(sqlite, now, options.leaseMs ?? LEASE_MS);
  const report: DispatchReport = { delivered: 0, retried: 0, dead: 0 };

  for (const row of rows) {
    const envelope = JSON.parse(row.payload) as EventEnvelope;
    try {
      await options.deliver(envelope);
      sqlite
        .prepare("UPDATE core_outbox SET status = 'delivered', leased_until = NULL, last_error = NULL, updated_at = ? WHERE id = ?")
        .run(now.toISOString(), row.id);
      report.delivered += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const attempts = row.attempts + 1;
      if (attempts >= maxAttempts) {
        sqlite
          .prepare("UPDATE core_outbox SET status = 'dead', attempts = ?, last_error = ?, leased_until = NULL, updated_at = ? WHERE id = ?")
          .run(attempts, message, now.toISOString(), row.id);
        report.dead += 1;
        options.onDeadLetter?.(row, message);
      } else {
        const next = new Date(now.getTime() + backoffMs(attempts)).toISOString();
        sqlite
          .prepare("UPDATE core_outbox SET status = 'pending', attempts = ?, last_error = ?, next_attempt_at = ?, leased_until = NULL, updated_at = ? WHERE id = ?")
          .run(attempts, message, next, now.toISOString(), row.id);
        report.retried += 1;
      }
    }
  }

  return report;
}
