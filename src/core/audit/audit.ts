import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AuditEntry, AuditPort } from '../ports/audit';
import type { Tx } from '../ports/tx';

export interface AuditRow {
  id: string;
  actor_user_id: string;
  module_id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before_hash: string | null;
  after_hash: string | null;
  ip: string | null;
  metadata: string | null;
  created_at: string;
}

/** Appends one audit row inside the caller's transaction. There is no update or delete path. */
export function appendAudit(tx: Tx, entry: AuditEntry, now = new Date()): string {
  const id = randomUUID();
  tx.sqlite
    .prepare(
      `INSERT INTO core_audit_logs (id, actor_user_id, module_id, action, entity_type, entity_id, before_hash, after_hash, ip, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      entry.actorUserId,
      entry.moduleId,
      entry.action,
      entry.entityType,
      entry.entityId,
      entry.beforeHash ?? null,
      entry.afterHash ?? null,
      entry.ip ?? null,
      entry.metadata === undefined ? null : JSON.stringify(entry.metadata),
      now.toISOString(),
    );
  return id;
}

export function createAuditPort(now?: () => Date): AuditPort {
  return {
    append(entry: AuditEntry, tx: Tx): void {
      appendAudit(tx, entry, now ? now() : new Date());
    },
  };
}

export function listAudit(
  sqlite: Database.Database,
  filter: { entityType?: string; entityId?: string; limit?: number } = {},
): AuditRow[] {
  const limit = filter.limit ?? 100;
  if (filter.entityType && filter.entityId) {
    return sqlite
      .prepare('SELECT * FROM core_audit_logs WHERE entity_type = ? AND entity_id = ? ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(filter.entityType, filter.entityId, limit) as AuditRow[];
  }
  if (filter.entityType) {
    return sqlite
      .prepare('SELECT * FROM core_audit_logs WHERE entity_type = ? ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(filter.entityType, limit) as AuditRow[];
  }
  return sqlite
    .prepare('SELECT * FROM core_audit_logs ORDER BY created_at DESC, id DESC LIMIT ?')
    .all(limit) as AuditRow[];
}
