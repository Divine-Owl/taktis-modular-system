import type Database from 'better-sqlite3';
import type { NotificationCondition, NotificationPort } from '../ports/notification';
import { ok } from '../ports/result';
import type { Tx } from '../ports/tx';

export const DEFAULT_REARM_MS = 24 * 60 * 60 * 1000;

export interface Alert {
  condition: NotificationCondition;
  conditionKey: string;
  title: string;
  body: string;
}

export function alertKey(alert: Pick<Alert, 'condition' | 'conditionKey'>): string {
  return `${alert.condition}:${alert.conditionKey}`;
}

/** Clears the dedupe row so the next occurrence alerts again. */
export function rearmAlert(sqlite: Database.Database, key: string): void {
  sqlite.prepare('DELETE FROM core_alert_state WHERE condition_key = ?').run(key);
}

export function alertStateExists(sqlite: Database.Database, key: string): boolean {
  return (sqlite.prepare('SELECT COUNT(*) AS n FROM core_alert_state WHERE condition_key = ?').get(key) as { n: number }).n > 0;
}

export interface NotificationOptions {
  deliver: (alert: Alert) => void;
  now?: () => Date;
  rearmMs?: number;
}

/**
 * Owner alerts only; there is no inbox. One alert per condition key inside the
 * re-arm window. The state row and the delivery row are written in the caller's
 * transaction.
 */
export function createNotificationPort(sqlite: Database.Database, options: NotificationOptions): NotificationPort {
  return {
    alert(input, tx: Tx) {
      const now = options.now ? options.now() : new Date();
      const key = alertKey(input);
      const row = tx.sqlite.prepare('SELECT last_sent_at FROM core_alert_state WHERE condition_key = ?').get(key) as
        | { last_sent_at: string }
        | undefined;
      const window = options.rearmMs ?? DEFAULT_REARM_MS;
      if (row && now.getTime() - new Date(row.last_sent_at).getTime() < window) {
        return ok({ sent: false });
      }

      tx.sqlite
        .prepare(
          'INSERT INTO core_alert_state (condition_key, last_sent_at) VALUES (?, ?) ON CONFLICT(condition_key) DO UPDATE SET last_sent_at = excluded.last_sent_at',
        )
        .run(key, now.toISOString());
      options.deliver(input);
      return ok({ sent: true });
    },
  };
}
