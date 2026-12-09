import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { Tx } from '../../core/ports/tx';
import { findLocation } from './locations';
import type { LevelChangeHook, MovementRow, StockLevelRow } from './schema';

export interface PostMovementInput {
  productId: string;
  locationId: string;
  delta: number;
  reason: string;
  sourceType: string;
  sourceId: string;
  idempotencyKey: string;
  actorUserId: string;
  note?: string | null;
}

export interface PostMovementResult {
  movementId: string;
  onHand: number;
  replayed: boolean;
}

export function findMovementByIdempotency(sqlite: Database.Database, key: string): MovementRow | null {
  return (sqlite.prepare('SELECT * FROM wh_stock_movements WHERE idempotency_key = ?').get(key) as
    | MovementRow
    | undefined) ?? null;
}

export function getLevel(sqlite: Database.Database, locationId: string, productId: string): StockLevelRow | null {
  return (
    (sqlite
      .prepare('SELECT * FROM wh_stock_levels WHERE location_id = ? AND product_id = ?')
      .get(locationId, productId) as StockLevelRow | undefined) ?? null
  );
}

/**
 * WH-02: one append-only movement plus the level cache update in the caller's
 * transaction. The ledger is the truth; on_hand is a cache equal to the sum of
 * deltas. A replay of the same idempotency key returns the stored movement and
 * writes nothing.
 *
 * WH-05: the optional hook runs inside the same transaction with the before and
 * after on_hand, so the low-stock edge is judged from the write itself.
 */
export function postMovement(
  tx: Tx,
  input: PostMovementInput,
  now = new Date(),
  onLevel?: LevelChangeHook,
): PortResult<PostMovementResult> {
  if (!Number.isInteger(input.delta) || input.delta === 0) {
    return fail('conflict', 'delta must be a non-zero integer');
  }
  const location = findLocation(tx.sqlite, input.locationId);
  if (!location) return fail('conflict', `unknown location: ${input.locationId}`);

  const existing = findMovementByIdempotency(tx.sqlite, input.idempotencyKey);
  if (existing) {
    const level = getLevel(tx.sqlite, existing.location_id, existing.product_id);
    return ok({ movementId: existing.id, onHand: level?.on_hand ?? 0, replayed: true });
  }

  const level = getLevel(tx.sqlite, input.locationId, input.productId);
  const current = level?.on_hand ?? 0;
  const next = current + input.delta;
  if (next < 0) {
    return fail('conflict', `stock would go negative: ${current} + ${input.delta}`);
  }

  const id = randomUUID();
  const ts = now.toISOString();
  tx.sqlite
    .prepare(
      `INSERT INTO wh_stock_movements
        (id, product_id, location_id, delta, reason, source_type, source_id, idempotency_key, actor_user_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.productId,
      input.locationId,
      input.delta,
      input.reason,
      input.sourceType,
      input.sourceId,
      input.idempotencyKey,
      input.actorUserId,
      input.note ?? null,
      ts,
    );

  tx.sqlite
    .prepare(
      `INSERT INTO wh_stock_levels (location_id, product_id, on_hand, reserved, min_stock, updated_at)
       VALUES (?, ?, ?, 0, 5, ?)
       ON CONFLICT(location_id, product_id) DO UPDATE SET on_hand = ?, updated_at = excluded.updated_at`,
    )
    .run(input.locationId, input.productId, next, ts, next);

  onLevel?.(tx, { productId: input.productId, locationId: input.locationId, before: current, after: next }, now);

  return ok({ movementId: id, onHand: next, replayed: false });
}

/** Signed delta for one product/location, used by reports and invariants. */
export function movementSum(sqlite: Database.Database, locationId: string, productId: string): number {
  const row = sqlite
    .prepare('SELECT COALESCE(SUM(delta), 0) AS total FROM wh_stock_movements WHERE location_id = ? AND product_id = ?')
    .get(locationId, productId) as { total: number };
  return row.total;
}
