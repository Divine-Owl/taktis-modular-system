import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { makeEnvelope } from '../../core/events/bus';
import { enqueueOutbox } from '../../core/outbox/outbox';
import { fail, ok, type PortFailureReason, type PortResult } from '../../core/ports/result';
import type { StockPort } from '../../core/ports/stock';
import { getBatch } from './batches';
import { applyBatchCost } from './costing';

class Abort extends Error {
  constructor(
    readonly reason: PortFailureReason,
    message: string,
  ) {
    super(message);
  }
}

export interface CompletePorts {
  stock: StockPort;
}

export interface CompleteInput {
  batchId: string;
  actualQty: number;
  actorUserId: string;
  note?: string | null;
}

export interface CompletedBatch {
  batchId: string;
  stage: string;
  actualQty: number;
  completedAt: string | null;
  alreadyCompleted: boolean;
  /** Null when the PR-06 add-on is off or its migration has not run. */
  costIdr: number | null;
}

/**
 * PR-05 and PR-08: completion consumes the reservation and receives the actual
 * output in one transaction, then moves the batch to completed. A second call
 * returns the stored row and moves no stock. Actual output is one number; the
 * variance against target is derived by yield.ts, not stored.
 */
export function completeBatch(
  sqlite: Database.Database,
  ports: CompletePorts,
  input: CompleteInput,
  now = new Date(),
): PortResult<CompletedBatch> {
  const batch = getBatch(sqlite, input.batchId);
  if (!batch) return fail('conflict', 'batch not found');
  if (batch.stage === 'completed') {
    return ok({
      batchId: batch.id,
      stage: batch.stage,
      actualQty: batch.actual_qty ?? 0,
      completedAt: batch.completed_at,
      alreadyCompleted: true,
      costIdr: batch.cost_idr ?? null,
    });
  }
  if (batch.stage === 'cancelled') return fail('conflict', 'a cancelled batch cannot complete');
  if (batch.stage === 'queued') return fail('conflict', 'start the batch before completing it');
  if (!Number.isFinite(input.actualQty) || input.actualQty <= 0) {
    return fail('conflict', 'actual output must be positive');
  }
  if (!batch.reservation_id || !batch.location_id) return fail('conflict', 'batch has no reservation to consume');

  const ts = now.toISOString();
  try {
    return withTx(sqlite, (tx) => {
      const consumed = ports.stock.consume(batch.reservation_id as string, tx);
      if (!consumed.ok) throw new Abort(consumed.reason, consumed.message ?? 'stock consumption failed');

      const received = ports.stock.receive(
        {
          productId: batch.product_id,
          locationId: batch.location_id as string,
          qty: input.actualQty,
          reason: 'production_output',
          refType: 'production_batch',
          refId: batch.id,
          idempotencyKey: `production-complete:${batch.id}`,
        },
        tx,
      );
      if (!received.ok) throw new Abort(received.reason, received.message ?? 'stock receipt failed');

      tx.sqlite
        .prepare("UPDATE prod_batches SET stage = 'completed', actual_qty = ?, completed_at = ?, updated_at = ? WHERE id = ?")
        .run(input.actualQty, ts, ts, batch.id);
      tx.sqlite.prepare('UPDATE prod_batch_materials SET consumed_qty = reserved_qty WHERE batch_id = ?').run(batch.id);
      const costIdr = applyBatchCost(tx, batch.id, now);
      tx.sqlite
        .prepare(
          `INSERT INTO prod_stage_logs (id, batch_id, from_stage, to_stage, actor_user_id, note, created_at)
           VALUES (?, ?, ?, 'completed', ?, ?, ?)`,
        )
        .run(randomUUID(), batch.id, batch.stage, input.actorUserId, input.note ?? 'completion', ts);

      appendAudit(
        tx,
        {
          moduleId: 'production',
          actorUserId: input.actorUserId,
          action: 'production.batch.completed',
          entityType: 'batch',
          entityId: batch.id,
          metadata: { actualQty: input.actualQty, targetQty: batch.target_qty },
        },
        now,
      );

      enqueueOutbox(
        tx,
        makeEnvelope({
          event: 'production.batch.completed',
          data: { batchId: batch.id, productId: batch.product_id, outputQty: input.actualQty },
          moduleId: 'production',
          actorUserId: input.actorUserId,
          eventId: randomUUID(),
          occurredAt: ts,
        }),
        'bus',
        now,
      );

      return ok({
        batchId: batch.id,
        stage: 'completed',
        actualQty: input.actualQty,
        completedAt: ts,
        alreadyCompleted: false,
        costIdr,
      });
    });
  } catch (error) {
    if (error instanceof Abort) return fail(error.reason, error.message);
    throw error;
  }
}
