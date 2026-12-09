import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { makeEnvelope } from '../../core/events/bus';
import type { EventName } from '../../core/events/catalog';
import { enqueueOutbox } from '../../core/outbox/outbox';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { OrderRow, OrderStatus } from './schema';
import { getOrder } from './orders';

export const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  draft: ['confirmed', 'cancelled'],
  confirmed: ['paid', 'cancelled'],
  paid: ['fulfilled', 'cancelled'],
  fulfilled: [],
  cancelled: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

const EVENT_BY_STATUS: Partial<Record<OrderStatus, EventName>> = {
  confirmed: 'sales.order.confirmed',
  paid: 'sales.order.paid',
  fulfilled: 'sales.order.fulfilled',
  cancelled: 'sales.order.cancelled',
};

const TIMESTAMP_COLUMN: Partial<Record<OrderStatus, string>> = {
  confirmed: 'confirmed_at',
  paid: 'paid_at',
  fulfilled: 'fulfilled_at',
  cancelled: 'cancelled_at',
};

export interface TransitionInput {
  orderId: string;
  to: OrderStatus;
  actorUserId: string;
  reason?: string | null;
}

/**
 * SL-02: every status change goes through this function. An illegal transition
 * returns conflict before any write; a cancellation needs a reason. The audit
 * row and the post-commit notification row join the same transaction.
 */
export function transitionOrder(
  sqlite: Database.Database,
  input: TransitionInput,
  now = new Date(),
): PortResult<{ from: OrderStatus; to: OrderStatus }> {
  const order = getOrder(sqlite, input.orderId);
  if (!order) return fail('conflict', 'order not found');
  if (!canTransition(order.status, input.to)) {
    return fail('conflict', `illegal transition ${order.status} -> ${input.to}`);
  }
  if (input.to === 'cancelled' && (input.reason ?? '').trim() === '') {
    return fail('conflict', 'cancellation needs a reason');
  }

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const column = TIMESTAMP_COLUMN[input.to];
    tx.sqlite
      .prepare(
        `UPDATE sales_orders
         SET status = ?, updated_at = ?${column ? `, ${column} = ?` : ''}${input.to === 'cancelled' ? ', cancel_reason = ?' : ''}
         WHERE id = ?`,
      )
      .run(
        ...[
          input.to,
          ts,
          ...(column ? [ts] : []),
          ...(input.to === 'cancelled' ? [(input.reason ?? '').trim()] : []),
          input.orderId,
        ],
      );

    appendAudit(
      tx,
      {
        moduleId: 'sales',
        actorUserId: input.actorUserId,
        action: `sales.order.${input.to}`,
        entityType: 'order',
        entityId: input.orderId,
        metadata: { from: order.status, to: input.to, reason: input.reason ?? null },
      },
      now,
    );

    const event = EVENT_BY_STATUS[input.to];
    if (event) {
      enqueueOutbox(
        tx,
        makeEnvelope({
          event,
          data: { orderId: input.orderId, partyId: order.party_id, totalIdr: order.total_idr },
          moduleId: 'sales',
          actorUserId: input.actorUserId,
          eventId: randomUUID(),
          occurredAt: ts,
        }),
        'bus',
        now,
      );
    }

    return ok({ from: order.status, to: input.to });
  });
}

export function currentStatus(sqlite: Database.Database, orderId: string): OrderStatus | null {
  const row = sqlite.prepare('SELECT status FROM sales_orders WHERE id = ?').get(orderId) as
    | Pick<OrderRow, 'status'>
    | undefined;
  return row?.status ?? null;
}
