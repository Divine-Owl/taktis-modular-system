import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Tx } from '../../core/ports/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { findLocation } from './locations';
import { getLevel, postMovement } from './ledger';
import type { ReservationLineRow, ReservationRow } from './schema';

export interface ReserveInput {
  refType: 'sales_order' | 'production_batch';
  refId: string;
  locationId: string;
  items: Array<{ productId: string; qty: number }>;
  idempotencyKey: string;
}

function aggregate(items: Array<{ productId: string; qty: number }>): Map<string, number> {
  const totals = new Map<string, number>();
  for (const item of items) {
    if (!Number.isInteger(item.qty) || item.qty <= 0) throw new Error('reservation qty must be a positive integer');
    totals.set(item.productId, (totals.get(item.productId) ?? 0) + item.qty);
  }
  return totals;
}

export function findReservationByKey(sqlite: Database.Database, key: string): ReservationRow | null {
  return (sqlite.prepare('SELECT * FROM wh_reservations WHERE idempotency_key = ?').get(key) as
    | ReservationRow
    | undefined) ?? null;
}

export function getReservation(sqlite: Database.Database, id: string): ReservationRow | null {
  return (sqlite.prepare('SELECT * FROM wh_reservations WHERE id = ?').get(id) as ReservationRow | undefined) ?? null;
}

export function reservationLines(sqlite: Database.Database, reservationId: string): ReservationLineRow[] {
  return sqlite.prepare('SELECT * FROM wh_reservation_lines WHERE reservation_id = ?').all(reservationId) as ReservationLineRow[];
}

export function availabilityOf(
  sqlite: Database.Database,
  productId: string,
  locationId: string,
): { onHand: number; reserved: number; available: number } {
  const level = getLevel(sqlite, locationId, productId);
  const onHand = level?.on_hand ?? 0;
  const reserved = level?.reserved ?? 0;
  return { onHand, reserved, available: onHand - reserved };
}

/**
 * WH-06: reserve checks every line first, then inserts the reservation and its
 * lines and raises reserved. No shortage means no write at all. A replay of the
 * idempotency key returns the same reservation id.
 */
export function reserveInTx(tx: Tx, input: ReserveInput, now = new Date()): PortResult<{ reservationId: string }> {
  const existing = findReservationByKey(tx.sqlite, input.idempotencyKey);
  if (existing) return ok({ reservationId: existing.id });

  if (!findLocation(tx.sqlite, input.locationId)) return fail('conflict', `unknown location: ${input.locationId}`);
  if (input.items.length === 0) return fail('conflict', 'reservation needs at least one line');

  let totals: Map<string, number>;
  try {
    totals = aggregate(input.items);
  } catch (error) {
    return fail('conflict', error instanceof Error ? error.message : 'invalid reservation line');
  }

  for (const [productId, qty] of totals) {
    const available = availabilityOf(tx.sqlite, productId, input.locationId).available;
    if (available < qty) {
      return fail('conflict', `insufficient stock for ${productId}: available ${available}, needed ${qty}`);
    }
  }

  const id = randomUUID();
  const ts = now.toISOString();
  tx.sqlite
    .prepare(
      `INSERT INTO wh_reservations (id, ref_type, ref_id, status, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?)`,
    )
    .run(id, input.refType, input.refId, input.idempotencyKey, ts, ts);

  for (const [productId, qty] of totals) {
    tx.sqlite
      .prepare('INSERT INTO wh_reservation_lines (id, reservation_id, product_id, location_id, qty) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), id, productId, input.locationId, qty);
    tx.sqlite
      .prepare('UPDATE wh_stock_levels SET reserved = reserved + ?, updated_at = ? WHERE location_id = ? AND product_id = ?')
      .run(qty, ts, input.locationId, productId);
  }

  return ok({ reservationId: id });
}

/** WH-06: release restores reserved and never touches on_hand. */
export function releaseInTx(tx: Tx, reservationId: string, now = new Date()): PortResult<void> {
  const reservation = getReservation(tx.sqlite, reservationId);
  if (!reservation) return fail('conflict', 'reservation not found');
  if (reservation.status !== 'open') return fail('conflict', `reservation is ${reservation.status}`);

  const ts = now.toISOString();
  for (const line of reservationLines(tx.sqlite, reservationId)) {
    tx.sqlite
      .prepare('UPDATE wh_stock_levels SET reserved = reserved - ?, updated_at = ? WHERE location_id = ? AND product_id = ?')
      .run(line.qty, ts, line.location_id, line.product_id);
  }
  tx.sqlite.prepare("UPDATE wh_reservations SET status = 'released', updated_at = ? WHERE id = ?").run(ts, reservationId);
  return ok(undefined);
}

/** WH-06: consume posts one outbound movement per line and clears reserved. */
export function consumeInTx(tx: Tx, reservationId: string, actorUserId: string, now = new Date()): PortResult<void> {
  const reservation = getReservation(tx.sqlite, reservationId);
  if (!reservation) return fail('conflict', 'reservation not found');
  if (reservation.status !== 'open') return fail('conflict', `reservation is ${reservation.status}`);

  const lines = reservationLines(tx.sqlite, reservationId);
  for (const line of lines) {
    const onHand = getLevel(tx.sqlite, line.location_id, line.product_id)?.on_hand ?? 0;
    if (onHand < line.qty) {
      return fail('conflict', `insufficient on hand for ${line.product_id}: ${onHand} < ${line.qty}`);
    }
  }

  const ts = now.toISOString();
  for (const line of lines) {
    const movement = postMovement(
      tx,
      {
        productId: line.product_id,
        locationId: line.location_id,
        delta: -line.qty,
        reason: 'reservation_consume',
        sourceType: reservation.ref_type,
        sourceId: reservation.ref_id,
        idempotencyKey: `consume:${reservationId}:${line.product_id}`,
        actorUserId,
      },
      now,
    );
    if (!movement.ok) return fail(movement.reason, movement.message);
    tx.sqlite
      .prepare('UPDATE wh_stock_levels SET reserved = reserved - ?, updated_at = ? WHERE location_id = ? AND product_id = ?')
      .run(line.qty, ts, line.location_id, line.product_id);
  }
  tx.sqlite.prepare("UPDATE wh_reservations SET status = 'consumed', updated_at = ? WHERE id = ?").run(ts, reservationId);
  return ok(undefined);
}
