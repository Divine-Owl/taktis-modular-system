import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { getOrder } from './orders';
import type { ShipmentRow } from './schema';

export interface ShipmentInput {
  orderId: string;
  courier: string;
  trackingNumber: string;
}

export function getShipment(sqlite: Database.Database, orderId: string): ShipmentRow | null {
  return (sqlite.prepare('SELECT * FROM sales_shipments WHERE order_id = ?').get(orderId) as ShipmentRow | undefined) ?? null;
}

/**
 * SL-14: one shipment per order, so the tracking number has a single home. It
 * can be corrected while the order is not yet fulfilled. No courier API is
 * called here: the number is typed or pasted by the operator.
 */
export function saveShipment(
  sqlite: Database.Database,
  input: ShipmentInput,
  now = new Date(),
): PortResult<ShipmentRow> {
  const courier = input.courier.trim();
  const trackingNumber = input.trackingNumber.trim();
  if (courier === '') return fail('conflict', 'courier is required');
  if (trackingNumber === '') return fail('conflict', 'tracking number is required');

  const order = getOrder(sqlite, input.orderId);
  if (!order) return fail('conflict', 'order not found');
  if (order.status === 'cancelled') return fail('conflict', 'a cancelled order has no shipment');
  if (order.status === 'fulfilled') return fail('conflict', 'a fulfilled order cannot change its shipment');

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const existing = getShipment(tx.sqlite, input.orderId);
    if (existing) {
      tx.sqlite
        .prepare('UPDATE sales_shipments SET courier = ?, tracking_number = ?, updated_at = ? WHERE order_id = ?')
        .run(courier, trackingNumber, ts, input.orderId);
    } else {
      tx.sqlite
        .prepare(
          `INSERT INTO sales_shipments (id, order_id, courier, tracking_number, shipped_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), input.orderId, courier, trackingNumber, ts, ts);
    }
    const stored = getShipment(tx.sqlite, input.orderId);
    if (!stored) return fail('conflict', 'shipment was not stored');
    return ok(stored);
  });
}
