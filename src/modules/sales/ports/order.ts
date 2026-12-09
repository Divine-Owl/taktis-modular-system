import type Database from 'better-sqlite3';
import type { OrderPort } from '../../../core/ports/order';
import { ok } from '../../../core/ports/result';
import type { OrderRow } from '../schema';

function paidFlag(sqlite: Database.Database, order: OrderRow): boolean {
  const row = sqlite
    .prepare('SELECT COALESCE(SUM(amount_idr), 0) AS paid FROM sales_payments WHERE order_id = ?')
    .get(order.id) as { paid: number };
  return order.total_idr > 0 && row.paid >= order.total_idr;
}

/**
 * SL-12: the read-only projection other modules use. Status is the stored
 * order status; paid is derived from the payment rows so it matches the
 * payment page; fulfilled is the terminal state.
 */
export function createOrderPort(sqlite: Database.Database): OrderPort {
  return {
    async getStatus(orderId) {
      const order = sqlite.prepare('SELECT * FROM sales_orders WHERE id = ?').get(orderId) as OrderRow | undefined;
      if (!order) return { ok: false, reason: 'unavailable', message: `order ${orderId} not found` };
      return ok({
        status: order.status,
        paid: paidFlag(sqlite, order),
        fulfilled: order.status === 'fulfilled',
        total: order.total_idr,
        updatedAt: order.updated_at,
      });
    },
    async listByParty(partyId, limit) {
      const capped = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 20;
      const rows = sqlite
        .prepare(
          'SELECT id, status, total_idr, created_at FROM sales_orders WHERE party_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
        )
        .all(partyId, capped) as Array<{ id: string; status: string; total_idr: number; created_at: string }>;
      return ok(rows.map((row) => ({ orderId: row.id, status: row.status, total: row.total_idr, createdAt: row.created_at })));
    },
  };
}
