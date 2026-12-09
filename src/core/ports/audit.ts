import type { Tx } from './tx';

export interface AuditEntry {
  moduleId: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
}

export interface AuditPort {
  append(entry: AuditEntry, tx: Tx): Promise<void>;
}
