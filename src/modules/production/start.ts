import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { makeEnvelope } from '../../core/events/bus';
import { enqueueOutbox } from '../../core/outbox/outbox';
import type { LocationPort } from '../../core/ports/location';
import { fail, ok, type PortFailureReason, type PortResult } from '../../core/ports/result';
import type { StockPort } from '../../core/ports/stock';
import { batchMaterials, getBatch } from './batches';

class Abort extends Error {
  constructor(
    readonly reason: PortFailureReason,
    message: string,
  ) {
    super(message);
  }
}

export interface StartPorts {
  stock: StockPort;
  location: LocationPort;
}

export interface StartInput {
  batchId: string;
  actorUserId: string;
  locationId?: string;
}

export interface StartedBatch {
  batchId: string;
  stage: string;
  reservationId: string | null;
  locationId: string | null;
  alreadyStarted: boolean;
}

/**
 * PR-03: starting a batch reserves every planned material through StockPort in
 * the same transaction as the stage move. A shortage returns conflict and the
 * batch stays queued with no reservation and no log. The reservation key makes
 * a retry safe, and a later call returns the stored result.
 */
export async function startBatch(
  sqlite: Database.Database,
  ports: StartPorts,
  input: StartInput,
  now = new Date(),
): Promise<PortResult<StartedBatch>> {
  const batch = getBatch(sqlite, input.batchId);
  if (!batch) return fail('conflict', 'batch not found');
  if (batch.stage === 'cancelled') return fail('conflict', 'a cancelled batch cannot start');
  if (batch.stage !== 'queued') {
    return ok({
      batchId: batch.id,
      stage: batch.stage,
      reservationId: batch.reservation_id,
      locationId: batch.location_id,
      alreadyStarted: true,
    });
  }

  const materials = batchMaterials(sqlite, batch.id);
  if (materials.length === 0) return fail('conflict', 'batch has no planned materials');

  let locationId: string;
  if (input.locationId) {
    locationId = input.locationId;
  } else {
    const location = await ports.location.default();
    if (!location.ok) return fail(location.reason, location.message ?? 'no stock location');
    locationId = location.data.locationId;
  }

  const ts = now.toISOString();
  try {
    return withTx(sqlite, (tx) => {
      const reservation = ports.stock.reserve(
        {
          refType: 'production_batch',
          refId: batch.id,
          locationId,
          items: materials.map((material) => ({ productId: material.component_product_id, qty: material.planned_qty })),
          idempotencyKey: `production-start:${batch.id}`,
        },
        tx,
      );
      if (!reservation.ok) throw new Abort(reservation.reason, reservation.message ?? 'stock reservation failed');

      tx.sqlite
        .prepare(
          "UPDATE prod_batches SET stage = 'in_progress', started_at = ?, updated_at = ?, location_id = ?, reservation_id = ? WHERE id = ?",
        )
        .run(ts, ts, locationId, reservation.data.reservationId, batch.id);
      tx.sqlite
        .prepare('UPDATE prod_batch_materials SET reserved_qty = planned_qty WHERE batch_id = ?')
        .run(batch.id);
      tx.sqlite
        .prepare(
          `INSERT INTO prod_stage_logs (id, batch_id, from_stage, to_stage, actor_user_id, note, created_at)
           VALUES (?, ?, 'queued', 'in_progress', ?, ?, ?)`,
        )
        .run(randomUUID(), batch.id, input.actorUserId, 'start: materials reserved', ts);

      appendAudit(
        tx,
        {
          moduleId: 'production',
          actorUserId: input.actorUserId,
          action: 'production.batch.started',
          entityType: 'batch',
          entityId: batch.id,
          metadata: { reservationId: reservation.data.reservationId, locationId },
        },
        now,
      );

      enqueueOutbox(
        tx,
        makeEnvelope({
          event: 'production.batch.started',
          data: { batchId: batch.id, productId: batch.product_id, targetQty: batch.target_qty },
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
        stage: 'in_progress',
        reservationId: reservation.data.reservationId,
        locationId,
        alreadyStarted: false,
      });
    });
  } catch (error) {
    if (error instanceof Abort) return fail(error.reason, error.message);
    throw error;
  }
}
