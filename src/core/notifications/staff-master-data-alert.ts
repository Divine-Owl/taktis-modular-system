import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../audit/audit';
import type { Role } from '../auth/permissions';
import type { NotificationPort } from '../ports/notification';
import type { Tx } from '../ports/tx';
import { createNotificationPort } from './notifications';

export interface MasterDataActor {
  id: string;
  role: Role;
  name?: string;
}

export interface MasterDataAction {
  action: string;
  entityType: string;
  entityId: string;
  moduleId?: string;
  summary?: string;
  metadata?: Record<string, unknown>;
}

export interface RecordMasterDataChangeInput {
  actor: MasterDataActor;
  actions: MasterDataAction[];
}

export function createOutboxNotificationPort(
  sqlite: Database.Database,
  now: () => Date = () => new Date(),
): NotificationPort {
  return createNotificationPort(sqlite, {
    now,
    deliver: (alert) => {
      const ts = now().toISOString();
      sqlite
        .prepare(
          `INSERT INTO core_outbox (id, event, target, payload, attempts, status, next_attempt_at, leased_until, last_error, created_at, updated_at)
           VALUES (?, ?, 'owner_alert', ?, 0, 'pending', ?, NULL, NULL, ?, ?)`,
        )
        .run(randomUUID(), `owner.alert.${alert.condition}`, JSON.stringify(alert), ts, ts, ts);
    },
  });
}

/**
 * Always writes one core_audit_logs row per action inside `tx`.
 * When `actor.role !== 'owner'`, emits ONE combined NotificationPort.alert
 * summarizing all master-data changes in the submission; skips alerting for `owner`.
 */
export function recordMasterDataChange(
  _sqlite: Database.Database,
  notifications: NotificationPort,
  tx: Tx,
  input: RecordMasterDataChangeInput,
  now = new Date(),
): { audited: number; alerted: boolean } {
  if (input.actions.length === 0) {
    return { audited: 0, alerted: false };
  }

  for (const item of input.actions) {
    appendAudit(
      tx,
      {
        actorUserId: input.actor.id,
        moduleId: item.moduleId ?? 'core',
        action: item.action,
        entityType: item.entityType,
        entityId: item.entityId,
        metadata: item.metadata,
      },
      now,
    );
  }

  if (input.actor.role === 'owner') {
    return { audited: input.actions.length, alerted: false };
  }

  const actorLabel = input.actor.name?.trim() || input.actor.id;
  const lines = input.actions.map((a) => a.summary ?? `${a.action} (${a.entityType}:${a.entityId})`);
  const res = notifications.alert(
    {
      condition: 'master_data_changed',
      conditionKey: `${input.actor.id}:${randomUUID()}`,
      title: `Perubahan data master oleh ${actorLabel} (${input.actions.length})`,
      body: lines.join('; '),
    },
    tx,
  );

  return { audited: input.actions.length, alerted: res.ok && res.data.sent };
}
