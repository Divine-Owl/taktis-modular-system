import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import type { FilePort } from '../../core/ports/file';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { getOrder } from './orders';
import type { PaymentMethod, PaymentRow } from './schema';
import { transitionOrder } from './status';

export type PaymentState = 'unpaid' | 'partial' | 'paid' | 'overpaid';

export interface PaymentSummary {
  orderId: string;
  totalIdr: number;
  paidIdr: number;
  balanceIdr: number;
  state: PaymentState;
}

export interface RecordPaymentInput {
  orderId: string;
  method: PaymentMethod;
  amountIdr: number;
  recordedBy: string;
  paidAt?: Date;
  proof?: { filename: string; mimeType: string; bytes: Uint8Array };
}

export interface PaymentPorts {
  files?: FilePort;
}

export function listPayments(sqlite: Database.Database, orderId: string): PaymentRow[] {
  return sqlite
    .prepare('SELECT * FROM sales_payments WHERE order_id = ? ORDER BY paid_at, created_at')
    .all(orderId) as PaymentRow[];
}

/**
 * SL-06: payment status is never typed by hand. The state comes from the sum of
 * recorded payments against the order total, so a deleted or corrected row
 * would move it back. No delete is exposed.
 */
export function paymentSummary(sqlite: Database.Database, orderId: string): PaymentSummary | null {
  const order = getOrder(sqlite, orderId);
  if (!order) return null;
  const row = sqlite
    .prepare('SELECT COALESCE(SUM(amount_idr), 0) AS paid FROM sales_payments WHERE order_id = ?')
    .get(orderId) as { paid: number };
  const paidIdr = row.paid;
  const balanceIdr = order.total_idr - paidIdr;
  const state: PaymentState =
    paidIdr === 0 ? 'unpaid' : paidIdr < order.total_idr ? 'partial' : paidIdr === order.total_idr ? 'paid' : 'overpaid';
  return { orderId, totalIdr: order.total_idr, paidIdr, balanceIdr, state };
}

/**
 * Records one manual payment. A proof image or PDF goes through FilePort in the
 * same transaction. Reaching the total moves a confirmed order to paid; going
 * past it stays paid and is flagged overpaid; staying below it keeps the order
 * confirmed and flagged partial.
 */
export function recordPayment(
  sqlite: Database.Database,
  ports: PaymentPorts,
  input: RecordPaymentInput,
  now = new Date(),
): PortResult<{ paymentId: string; summary: PaymentSummary }> {
  if (!Number.isInteger(input.amountIdr) || input.amountIdr <= 0) {
    return fail('conflict', 'payment amount must be a positive integer');
  }

  const order = getOrder(sqlite, input.orderId);
  if (!order) return fail('conflict', 'order not found');
  if (order.status === 'draft') return fail('conflict', 'confirm the order before recording a payment');
  if (order.status === 'cancelled') return fail('conflict', 'a cancelled order takes no payment');
  if (order.status === 'fulfilled') return fail('conflict', 'a fulfilled order takes no payment');
  if (input.proof && !ports.files) return fail('unavailable', 'file port is not available');

  const paidAt = (input.paidAt ?? now).toISOString();

  return withTx(sqlite, (tx) => {
    let proofFileId: string | null = null;
    if (input.proof && ports.files) {
      const stored = ports.files.store(
        { moduleId: 'sales', filename: input.proof.filename, mimeType: input.proof.mimeType, bytes: input.proof.bytes },
        tx,
      );
      if (!stored.ok) return stored as PortResult<never>;
      proofFileId = stored.data.fileId;
    }

    const paymentId = randomUUID();
    tx.sqlite
      .prepare(
        `INSERT INTO sales_payments
          (id, order_id, method, amount_idr, proof_file_id, paid_at, recorded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(paymentId, order.id, input.method, input.amountIdr, proofFileId, paidAt, input.recordedBy, now.toISOString());

    const summary = paymentSummary(tx.sqlite, order.id);
    if (!summary) return fail('conflict', 'order not found');

    if ((summary.state === 'paid' || summary.state === 'overpaid') && order.status === 'confirmed') {
      const transitioned = transitionOrder(
        tx.sqlite,
        { orderId: order.id, to: 'paid', actorUserId: input.recordedBy },
        now,
      );
      if (!transitioned.ok) return transitioned as PortResult<never>;
    }

    appendAudit(
      tx,
      {
        moduleId: 'sales',
        actorUserId: input.recordedBy,
        action: 'sales.payment.recorded',
        entityType: 'order',
        entityId: order.id,
        metadata: {
          paymentId,
          amountIdr: input.amountIdr,
          method: input.method,
          proofFileId,
          state: summary.state,
        },
      },
      now,
    );

    return ok({ paymentId, summary });
  });
}
