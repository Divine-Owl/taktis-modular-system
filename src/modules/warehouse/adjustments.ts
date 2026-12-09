import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { postMovement, type PostMovementResult } from './ledger';

export const ADJUSTMENT_REASONS = [
  'damage',
  'loss',
  'theft',
  'sample',
  'return',
  'correction',
  'expired',
  'other',
] as const;

export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export interface AdjustmentInput {
  productId: string;
  locationId: string;
  delta: number;
  reason: AdjustmentReason;
  actorUserId: string;
  note?: string | null;
  idempotencyKey: string;
}

export type AdjustmentResult =
  | { ok: true; movement: PostMovementResult }
  | { ok: false; reason: 'conflict'; message: string };

/**
 * WH-03: a manual adjustment needs a reason from the fixed list, writes exactly
 * one movement, and leaves one audit row in the same transaction.
 */
export function adjustStock(sqlite: Database.Database, input: AdjustmentInput, now = new Date()): AdjustmentResult {
  if (!(ADJUSTMENT_REASONS as readonly string[]).includes(input.reason)) {
    return { ok: false, reason: 'conflict', message: `unknown reason: ${input.reason}` };
  }

  return withTx(sqlite, (tx) => {
    const movement = postMovement(
      tx,
      {
        productId: input.productId,
        locationId: input.locationId,
        delta: input.delta,
        reason: input.reason,
        sourceType: 'adjustment',
        sourceId: input.idempotencyKey,
        idempotencyKey: input.idempotencyKey,
        actorUserId: input.actorUserId,
        note: input.note ?? null,
      },
      now,
    );
    if (!movement.ok) return { ok: false as const, reason: 'conflict' as const, message: movement.message ?? 'adjustment failed' };

    if (!movement.data.replayed) {
      appendAudit(
        tx,
        {
          moduleId: 'warehouse',
          actorUserId: input.actorUserId,
          action: 'warehouse.stock.adjusted',
          entityType: 'product',
          entityId: input.productId,
          metadata: { delta: input.delta, reason: input.reason, locationId: input.locationId },
        },
        now,
      );
    }
    return { ok: true as const, movement: movement.data };
  });
}
