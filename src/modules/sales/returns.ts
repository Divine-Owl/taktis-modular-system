import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { hasAddon } from '../../core/license/license';
import { nextDocumentNumber } from '../../core/numbering/numbering';
import type { StockPort } from '../../core/ports/stock';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { getOrder, orderItems } from './orders';
import type { OrderItemRow } from './schema';

export interface ReturnRow {
  id: string;
  number: string;
  order_id: string;
  reason: string;
  refund_idr: number;
  stock_returned: number;
  location_id: string | null;
  idempotency_key: string;
  created_by: string;
  created_at: string;
}

export interface ReturnItemRow {
  id: string;
  return_id: string;
  order_item_id: string;
  product_id: string;
  qty: number;
  resellable: number;
  refund_idr: number;
}

export interface ReturnLineInput {
  orderItemId: string;
  qty: number;
  refundIdr?: number;
  resellable?: boolean;
}

export interface CreateReturnInput {
  orderId: string;
  lines: ReturnLineInput[];
  reason: string;
  idempotencyKey: string;
  actorUserId: string;
  stock?: { port: StockPort; locationId?: string | null };
}

export interface ReturnResult {
  return: ReturnRow;
  items: ReturnItemRow[];
  created: boolean;
}

function returnById(sqlite: Database.Database, id: string): ReturnRow | null {
  return (sqlite.prepare('SELECT * FROM sales_returns WHERE id = ?').get(id) as ReturnRow | undefined) ?? null;
}

function returnItems(sqlite: Database.Database, returnId: string): ReturnItemRow[] {
  return sqlite
    .prepare('SELECT * FROM sales_return_items WHERE return_id = ? ORDER BY order_item_id')
    .all(returnId) as ReturnItemRow[];
}

export function getReturn(sqlite: Database.Database, returnId: string): ReturnResult | null {
  const row = returnById(sqlite, returnId);
  return row ? { return: row, items: returnItems(sqlite, returnId), created: false } : null;
}

export function listReturns(sqlite: Database.Database, orderId: string): ReturnResult[] {
  const rows = sqlite
    .prepare('SELECT * FROM sales_returns WHERE order_id = ? ORDER BY created_at, id')
    .all(orderId) as ReturnRow[];
  return rows.map((row) => ({ return: row, items: returnItems(sqlite, row.id), created: false }));
}

export function returnedQty(sqlite: Database.Database, orderId: string): Map<string, number> {
  const rows = sqlite
    .prepare(
      `SELECT i.order_item_id, COALESCE(SUM(i.qty), 0) AS qty
       FROM sales_return_items i
       JOIN sales_returns r ON r.id = i.return_id
       WHERE r.order_id = ?
       GROUP BY i.order_item_id`,
    )
    .all(orderId) as Array<{ order_item_id: string; qty: number }>;
  return new Map(rows.map((row) => [row.order_item_id, row.qty]));
}

class Abort extends Error {
  constructor(
    readonly reason: 'conflict' | 'unavailable',
    message: string,
  ) {
    super(message);
  }
}

/**
 * SL-09: a return is a separate record against a fulfilled order. Every line
 * must belong to the order, cumulative returned quantity may not pass the sold
 * quantity, and an optional stock return goes through StockPort.receive for the
 * resellable lines only. The order status is never touched.
 */
export function createReturn(
  sqlite: Database.Database,
  input: CreateReturnInput,
  now = new Date(),
): PortResult<ReturnResult> {
  if (!hasAddon('SL-09')) return fail('unavailable', 'returns add-on is not licensed');
  if (input.lines.length === 0) return fail('conflict', 'a return needs at least one line');
  if (input.reason.trim() === '') return fail('conflict', 'a return needs a reason');
  if (input.idempotencyKey.trim() === '') return fail('conflict', 'an idempotency key is required');

  const existing = sqlite
    .prepare('SELECT * FROM sales_returns WHERE idempotency_key = ?')
    .get(input.idempotencyKey.trim()) as ReturnRow | undefined;
  if (existing) return ok({ return: existing, items: returnItems(sqlite, existing.id), created: false });

  const order = getOrder(sqlite, input.orderId);
  if (!order) return fail('conflict', 'order not found');
  if (order.status !== 'fulfilled') return fail('conflict', 'only a fulfilled order can be returned');

  const sold = new Map<string, OrderItemRow>(orderItems(sqlite, order.id).map((item) => [item.id, item]));
  const already = returnedQty(sqlite, order.id);
  const seen = new Set<string>();
  let refundTotal = 0;
  let needsStock = false;

  for (const line of input.lines) {
    const item = sold.get(line.orderItemId);
    if (!item) return fail('conflict', `line does not belong to order: ${line.orderItemId}`);
    if (seen.has(line.orderItemId)) return fail('conflict', `duplicate line: ${line.orderItemId}`);
    seen.add(line.orderItemId);
    if (!Number.isInteger(line.qty) || line.qty <= 0) return fail('conflict', 'return qty must be a positive integer');
    const used = already.get(line.orderItemId) ?? 0;
    if (used + line.qty > item.qty) {
      return fail('conflict', `return qty exceeds sold qty for ${item.sku_snapshot}`);
    }
    if (line.refundIdr !== undefined && (!Number.isInteger(line.refundIdr) || line.refundIdr < 0)) {
      return fail('conflict', 'refund must be a non-negative integer');
    }
    refundTotal += line.refundIdr ?? 0;
    if (line.resellable) needsStock = true;
  }

  let shouldReturnStock = needsStock;
  if (needsStock && !input.stock) {
    if (order.location_id === null) {
      shouldReturnStock = false;
    } else {
      return fail('unavailable', 'stock port is not available for a resellable return');
    }
  }
  if (shouldReturnStock && input.stock && !(input.stock.locationId ?? order.location_id)) {
    if (order.stock_verified === 0) {
      shouldReturnStock = false;
    } else {
      return fail('conflict', 'a location is required to return stock');
    }
  }

  const ts = now.toISOString();
  try {
    return withTx(sqlite, (tx) => {
      const number = nextDocumentNumber(tx, { documentType: 'sales_return', prefix: 'RET-', pad: 4 });
      if (!number.ok) return number as PortResult<never>;
      const returnId = randomUUID();
      tx.sqlite
        .prepare(
          `INSERT INTO sales_returns
            (id, number, order_id, reason, refund_idr, stock_returned, location_id, idempotency_key, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          returnId,
          number.data.value,
          order.id,
          input.reason.trim(),
          refundTotal,
          shouldReturnStock ? 1 : 0,
          shouldReturnStock ? (input.stock?.locationId ?? order.location_id) : null,
          input.idempotencyKey.trim(),
          input.actorUserId,
          ts,
        );

      const locationId = input.stock?.locationId ?? order.location_id ?? '';
      for (const line of input.lines) {
        const item = sold.get(line.orderItemId) as OrderItemRow;
        tx.sqlite
          .prepare(
            `INSERT INTO sales_return_items
              (id, return_id, order_item_id, product_id, qty, resellable, refund_idr)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            returnId,
            item.id,
            item.product_id,
            line.qty,
            line.resellable ? 1 : 0,
            line.refundIdr ?? 0,
          );

        if (line.resellable && shouldReturnStock && input.stock) {
          const received = input.stock.port.receive(
            {
              productId: item.product_id,
              locationId,
              qty: line.qty,
              reason: 'sales_return',
              refType: 'sales_return',
              refId: returnId,
              idempotencyKey: `return:${input.idempotencyKey.trim()}:${item.id}`,
            },
            tx,
          );
          if (!received.ok) throw new Abort(received.reason === 'conflict' ? 'conflict' : 'unavailable', received.message ?? 'stock return failed');
        }
      }

      appendAudit(
        tx,
        {
          moduleId: 'sales',
          actorUserId: input.actorUserId,
          action: 'sales.return.created',
          entityType: 'return',
          entityId: returnId,
          metadata: { orderId: order.id, refundIdr: refundTotal, stockReturned: shouldReturnStock },
        },
        now,
      );

      return ok({ return: returnById(tx.sqlite, returnId) as ReturnRow, items: returnItems(tx.sqlite, returnId), created: true });
    });
  } catch (error) {
    if (error instanceof Abort) return fail(error.reason, error.message);
    const raced = sqlite
      .prepare('SELECT * FROM sales_returns WHERE idempotency_key = ?')
      .get(input.idempotencyKey.trim()) as ReturnRow | undefined;
    if (raced) return ok({ return: raced, items: returnItems(sqlite, raced.id), created: false });
    return fail('conflict', error instanceof Error ? error.message : 'return failed');
  }
}
