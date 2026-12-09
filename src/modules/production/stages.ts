import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { makeEnvelope } from '../../core/events/bus';
import { enqueueOutbox } from '../../core/outbox/outbox';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { getBatch } from './batches';
import type { Stage, StageLogRow } from './schema';

export const STAGES: Stage[] = ['queued', 'in_progress', 'qc', 'completed', 'cancelled'];

const FORWARD: Array<[Stage, Stage]> = [
  ['queued', 'in_progress'],
  ['in_progress', 'qc'],
  ['qc', 'completed'],
];

export function stageIndex(stage: Stage): number {
  return STAGES.indexOf(stage);
}

/** Forward is exactly the documented chain; a backward move needs a reason. */
export function allowedTransition(from: Stage, to: Stage, reason?: string | null): boolean {
  if (from === 'completed' || from === 'cancelled') return false;
  if (to === 'cancelled') return true;
  if (FORWARD.some(([a, b]) => a === from && b === to)) return true;
  if (stageIndex(to) < stageIndex(from)) return (reason ?? '').trim() !== '';
  return false;
}

const NEXT_STAGE: Partial<Record<Stage, Stage[]>> = {
  queued: ['in_progress', 'cancelled'],
  in_progress: ['qc', 'cancelled'],
  qc: ['completed', 'cancelled', 'in_progress'],
  completed: [],
  cancelled: [],
};

export interface AdvanceInput {
  batchId: string;
  to: Stage;
  actorUserId: string;
  reason?: string | null;
  note?: string | null;
}

export function stageLogs(sqlite: Database.Database, batchId: string): StageLogRow[] {
  return sqlite
    .prepare('SELECT * FROM prod_stage_logs WHERE batch_id = ? ORDER BY created_at, rowid')
    .all(batchId) as StageLogRow[];
}

/**
 * PR-04: one function moves a batch. A backward step needs a reason, terminal
 * stages never move, and completion is not reachable here because it consumes
 * and receives stock; completeBatch owns that edge.
 */
export function advanceStage(
  sqlite: Database.Database,
  input: AdvanceInput,
  now = new Date(),
): PortResult<{ from: Stage; to: Stage }> {
  const batch = getBatch(sqlite, input.batchId);
  if (!batch) return fail('conflict', 'batch not found');
  if (input.to === 'completed') return fail('conflict', 'use completeBatch to finish a batch');
  if (!allowedTransition(batch.stage, input.to, input.reason)) {
    return fail('conflict', `illegal transition ${batch.stage} -> ${input.to}`);
  }
  if (input.to === 'cancelled' && (input.reason ?? '').trim() === '') {
    return fail('conflict', 'cancellation needs a reason');
  }

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const columns = ['stage = ?', 'updated_at = ?'];
    const values: Array<string | null> = [input.to, ts];
    if (input.to === 'in_progress' && batch.started_at === null) {
      columns.push('started_at = ?');
      values.push(ts);
    }
    if (input.to === 'cancelled') {
      columns.push('cancelled_at = ?', 'cancel_reason = ?');
      values.push(ts, (input.reason ?? '').trim());
    }
    tx.sqlite.prepare(`UPDATE prod_batches SET ${columns.join(', ')} WHERE id = ?`).run(...values, batch.id);

    tx.sqlite
      .prepare(
        `INSERT INTO prod_stage_logs (id, batch_id, from_stage, to_stage, actor_user_id, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), batch.id, batch.stage, input.to, input.actorUserId, input.note ?? input.reason ?? null, ts);

    appendAudit(
      tx,
      {
        moduleId: 'production',
        actorUserId: input.actorUserId,
        action: 'production.stage.changed',
        entityType: 'batch',
        entityId: batch.id,
        metadata: { from: batch.stage, to: input.to, reason: input.reason ?? null },
      },
      now,
    );

    enqueueOutbox(
      tx,
      makeEnvelope({
        event: 'production.stage.changed',
        data: { batchId: batch.id, fromStage: batch.stage, toStage: input.to },
        moduleId: 'production',
        actorUserId: input.actorUserId,
        eventId: randomUUID(),
        occurredAt: ts,
      }),
      'bus',
      now,
    );

    return ok({ from: batch.stage, to: input.to });
  });
}

export function nextStages(stage: Stage): Stage[] {
  return NEXT_STAGE[stage] ?? [];
}
