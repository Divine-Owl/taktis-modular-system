import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../audit/audit';
import { setReadOnly } from './guard';
import { withTx } from '../db/tx';

export interface OverrideResult {
  ok: boolean;
  reason?: string;
}

/**
 * Only uid 0 may lift read-only. The override is a process-local escape hatch
 * and leaves an audit row naming the reason.
 */
export function overrideReadOnly(sqlite: Database.Database, input: { uid: number; reason: string }, now = new Date()): OverrideResult {
  if (input.uid !== 0) return { ok: false, reason: 'override requires uid 0' };
  withTx(sqlite, (tx) => {
    appendAudit(
      tx,
      {
        moduleId: 'core',
        actorUserId: `uid:${input.uid}`,
        action: 'license.override',
        entityType: 'license',
        entityId: 'read_only',
        metadata: { reason: input.reason, auditId: randomUUID() },
      },
      now,
    );
  });
  setReadOnly(null);
  return { ok: true };
}
