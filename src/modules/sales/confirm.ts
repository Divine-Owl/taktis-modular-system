import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import type { EventBus } from '../../core/events/bus';
import { makeEnvelope } from '../../core/events/bus';
import type { LocationPort } from '../../core/ports/location';
import type { MessagingPort } from '../../core/ports/messaging';
import { fail, ok, type PortFailureReason, type PortResult } from '../../core/ports/result';
import type { StockPort } from '../../core/ports/stock';
import { getOrder, orderItems } from './orders';
import type { OrderStatus } from './schema';

export interface ConfirmPorts {
  /** Both stock ports or neither. Warehouse absent means stock_verified=false. */
  location?: LocationPort;
  stock?: StockPort;
  messaging?: MessagingPort;
  bus?: EventBus;
}

export interface ConfirmedOrder {
  orderId: string;
  status: OrderStatus;
  reservationId: string | null;
  locationId: string | null;
  stockVerified: boolean;
}

class Abort extends Error {
  constructor(
    readonly reason: PortFailureReason,
    message: string,
  ) {
    super(message);
  }
}

/**
 * SL-03: confirm reserves stock, flips the status, and queues the WhatsApp
 * confirmation in one transaction. Any failure throws inside the transaction
 * and rolls the whole thing back. A second confirm returns the stored result.
 */
export async function confirmOrder(
  sqlite: Database.Database,
  ports: ConfirmPorts,
  input: { orderId: string; actorUserId: string },
  now = new Date(),
): Promise<PortResult<ConfirmedOrder>> {
  const order = getOrder(sqlite, input.orderId);
  if (!order) return fail('conflict', 'order not found');

  if (order.status === 'confirmed' || order.status === 'paid' || order.status === 'fulfilled') {
    return ok({
      orderId: order.id,
      status: order.status,
      reservationId: order.reservation_id,
      locationId: order.location_id,
      stockVerified: order.stock_verified === 1,
    });
  }
  if (order.status !== 'draft') return fail('conflict', `order is ${order.status}`);

  let warehousePresent = Boolean(ports.location && ports.stock);
  let locationId: string | null = null;
  if (warehousePresent && ports.location) {
    const location = await ports.location.default();
    if (!location.ok) {
      if (location.reason === 'unavailable') {
        warehousePresent = false;
      } else {
        return fail(location.reason, location.message ?? 'no stock location');
      }
    } else {
      locationId = location.data.locationId;
    }
  }

  const items = orderItems(sqlite, order.id);
  const customer = sqlite.prepare('SELECT phone FROM core_parties WHERE id = ?').get(order.party_id) as
    | { phone: string | null }
    | undefined;

  try {
    const result = withTx(sqlite, (tx) => {
      let reservationId: string | null = null;
      if (warehousePresent && ports.stock && locationId) {
        const reservation = ports.stock.reserve(
          {
            refType: 'sales_order',
            refId: order.id,
            locationId,
            items: items.map((item) => ({ productId: item.product_id, qty: item.qty })),
            idempotencyKey: `sales-confirm:${order.id}`,
          },
          tx,
        );
        if (!reservation.ok) throw new Abort(reservation.reason, reservation.message ?? 'stock reservation failed');
        reservationId = reservation.data.reservationId;
      }

      const ts = now.toISOString();
      tx.sqlite
        .prepare(
          `UPDATE sales_orders
           SET status = 'confirmed', confirmed_at = ?, updated_at = ?, stock_verified = ?, location_id = ?, reservation_id = ?
           WHERE id = ? AND status = 'draft'`,
        )
        .run(ts, ts, warehousePresent ? 1 : 0, locationId, reservationId, order.id);

      appendAudit(
        tx,
        {
          moduleId: 'sales',
          actorUserId: input.actorUserId,
          action: 'sales.order.confirmed',
          entityType: 'order',
          entityId: order.id,
          metadata: { reservationId, locationId, stockVerified: warehousePresent },
        },
        now,
      );

      if (ports.messaging && customer?.phone) {
        const message = ports.messaging.sendTemplate(
          {
            to: customer.phone,
            template: 'order_confirmed',
            variables: { number: order.number, total: String(order.total_idr) },
            idempotencyKey: `order-confirmed:${order.id}`,
          },
          tx,
        );
        if (!message.ok) throw new Abort(message.reason, message.message ?? 'confirmation message failed');
      }

      return ok<ConfirmedOrder>({
        orderId: order.id,
        status: 'confirmed',
        reservationId,
        locationId,
        stockVerified: warehousePresent,
      });
    });

    if (result.ok) {
      ports.bus?.emit(
        makeEnvelope({
          event: 'sales.order.confirmed',
          data: { orderId: order.id, partyId: order.party_id, totalIdr: order.total_idr },
          moduleId: 'sales',
          actorUserId: input.actorUserId,
          eventId: randomUUID(),
          occurredAt: now.toISOString(),
        }),
      );
    }

    return result;
  } catch (error) {
    if (error instanceof Abort) return fail(error.reason, error.message);
    throw error;
  }
}
