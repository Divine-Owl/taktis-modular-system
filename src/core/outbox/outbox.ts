import type Database from 'better-sqlite3';
import type { EventEnvelope } from '../events/catalog';
import type { Tx } from '../ports/tx';

export interface OutboxRow {
  id: string;
  event: string;
  target: string;
  payload: string;
  attempts: number;
  status: 'pending' | 'leased' | 'delivered' | 'dead';
  next_attempt_at: string;
  leased_until: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

/** Inserts one pending row in the caller's transaction. Nothing is delivered here. */
export function enqueueOutbox(tx: Tx, envelope: EventEnvelope, target = 'bus', now = new Date()): void {
  tx.sqlite
    .prepare(
      `INSERT INTO core_outbox (id, event, target, payload, attempts, status, next_attempt_at, leased_until, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 'pending', ?, NULL, NULL, ?, ?)`,
    )
    .run(envelope.eventId, envelope.event, target, JSON.stringify(envelope), now.toISOString(), now.toISOString(), now.toISOString());
}

export function outboxCount(sqlite: Database.Database, status?: OutboxRow['status']): number {
  if (status) {
    return (sqlite.prepare('SELECT COUNT(*) AS n FROM core_outbox WHERE status = ?').get(status) as { n: number }).n;
  }
  return (sqlite.prepare('SELECT COUNT(*) AS n FROM core_outbox').get() as { n: number }).n;
}

export function getOutboxRow(sqlite: Database.Database, id: string): OutboxRow | null {
  return (sqlite.prepare('SELECT * FROM core_outbox WHERE id = ?').get(id) as OutboxRow | undefined) ?? null;
}
