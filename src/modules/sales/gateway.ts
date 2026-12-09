import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../../core/db/tx';
import { hasAddon } from '../../core/license/license';
import type { PaymentPort } from '../../core/ports/payment';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { getOrder } from './orders';
import { paymentSummary, recordPayment, type PaymentSummary } from './payments';

export interface ChargeRow {
  id: string;
  order_id: string;
  provider: string;
  provider_charge_id: string;
  amount_idr: number;
  status: 'pending' | 'paid' | 'expired' | 'failed';
  redirect_url: string;
  idempotency_key: string;
  payment_id: string | null;
  created_at: string;
  updated_at: string;
  paid_at: string | null;
}

export interface CreateChargeInput {
  orderId: string;
  amountIdr: number;
  idempotencyKey: string;
}

export interface ChargeResult {
  charge: ChargeRow;
  created: boolean;
}

export interface CallbackInput {
  headers: Record<string, string>;
  rawBody: string;
  /** Recorded on the payment row and the audit trail; the gateway itself is not a user. */
  actorUserId?: string;
}

export interface CallbackResult {
  charge: ChargeRow;
  paymentId: string | null;
  summary: PaymentSummary | null;
  reconciled: boolean;
}

function chargeById(sqlite: Database.Database, id: string): ChargeRow | null {
  return (sqlite.prepare('SELECT * FROM sales_gateway_charges WHERE id = ?').get(id) as ChargeRow | undefined) ?? null;
}

function chargeByProviderId(sqlite: Database.Database, providerChargeId: string): ChargeRow | null {
  return (
    (sqlite.prepare('SELECT * FROM sales_gateway_charges WHERE provider_charge_id = ?').get(providerChargeId) as
      | ChargeRow
      | undefined) ?? null
  );
}

export function listCharges(sqlite: Database.Database, orderId: string): ChargeRow[] {
  return sqlite
    .prepare('SELECT * FROM sales_gateway_charges WHERE order_id = ? ORDER BY created_at, id')
    .all(orderId) as ChargeRow[];
}

export function getCharge(sqlite: Database.Database, chargeId: string): ChargeRow | null {
  return chargeById(sqlite, chargeId);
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
 * SL-07: opens a gateway charge on a confirmed order. The amount must equal the
 * order total, the provider id is unique, and a repeated idempotency key returns
 * the stored charge without a second provider call.
 */
export function createGatewayCharge(
  sqlite: Database.Database,
  port: PaymentPort,
  input: CreateChargeInput,
  now = new Date(),
): PortResult<ChargeResult> {
  if (!hasAddon('SL-07')) return fail('unavailable', 'payment gateway add-on is not licensed');
  if (input.idempotencyKey.trim() === '') return fail('conflict', 'an idempotency key is required');

  const existing = sqlite
    .prepare('SELECT * FROM sales_gateway_charges WHERE idempotency_key = ?')
    .get(input.idempotencyKey.trim()) as ChargeRow | undefined;
  if (existing) return ok({ charge: existing, created: false });

  const order = getOrder(sqlite, input.orderId);
  if (!order) return fail('conflict', 'order not found');
  if (order.status !== 'confirmed') return fail('conflict', 'only a confirmed order can open a gateway charge');
  if (input.amountIdr !== order.total_idr) {
    return fail('conflict', `charge amount must equal the order total ${order.total_idr}`);
  }

  const ts = now.toISOString();
  try {
    return withTx(sqlite, (tx) => {
      const created = port.createCharge(
        { orderId: order.id, amountIdr: input.amountIdr, idempotencyKey: input.idempotencyKey.trim() },
        tx,
      );
      if (!created.ok) throw new Abort(created.reason === 'conflict' ? 'conflict' : 'unavailable', created.message ?? 'charge failed');

      const id = randomUUID();
      tx.sqlite
        .prepare(
          `INSERT INTO sales_gateway_charges
            (id, order_id, provider, provider_charge_id, amount_idr, status, redirect_url, idempotency_key, created_at, updated_at)
           VALUES (?, ?, 'local', ?, ?, 'pending', ?, ?, ?, ?)`,
        )
        .run(id, order.id, created.data.chargeId, input.amountIdr, created.data.redirectUrl, input.idempotencyKey.trim(), ts, ts);

      return ok({ charge: chargeById(tx.sqlite, id) as ChargeRow, created: true });
    });
  } catch (error) {
    if (error instanceof Abort) return fail(error.reason, error.message);
    const raced = sqlite
      .prepare('SELECT * FROM sales_gateway_charges WHERE idempotency_key = ?')
      .get(input.idempotencyKey.trim()) as ChargeRow | undefined;
    if (raced) return ok({ charge: raced, created: false });
    return fail('conflict', error instanceof Error ? error.message : 'charge failed');
  }
}

/**
 * SL-07: verifies a signed callback through Core, matches it to a stored charge,
 * and records the gateway payment once. A duplicate callback returns the already
 * reconciled charge and writes nothing.
 */
export async function handleGatewayCallback(
  sqlite: Database.Database,
  port: PaymentPort,
  input: CallbackInput,
  now = new Date(),
): Promise<PortResult<CallbackResult>> {
  if (!hasAddon('SL-07')) return fail('unavailable', 'payment gateway add-on is not licensed');

  const verified = await port.verifyCallback({ headers: input.headers, rawBody: input.rawBody });
  if (!verified.ok) return verified as PortResult<never>;
  if (!verified.data.paid) return fail('conflict', 'callback does not report a paid charge');

  const charge = chargeByProviderId(sqlite, verified.data.chargeId);
  if (!charge) return fail('conflict', 'charge not found');
  if (charge.order_id !== verified.data.orderId) return fail('conflict', 'callback order does not match the charge');
  if (verified.data.amountIdr !== charge.amount_idr) return fail('conflict', 'callback amount does not match the charge');

  if (charge.status === 'paid') {
    return ok({
      charge,
      paymentId: charge.payment_id,
      summary: paymentSummary(sqlite, charge.order_id),
      reconciled: false,
    });
  }

  const actor = input.actorUserId ?? 'gateway';
  try {
    return withTx(sqlite, (tx) => {
      const paid = recordPayment(
        tx.sqlite,
        {},
        { orderId: charge.order_id, method: 'gateway', amountIdr: charge.amount_idr, recordedBy: actor, paidAt: now },
        now,
      );
      if (!paid.ok) throw new Abort(paid.reason === 'conflict' ? 'conflict' : 'unavailable', paid.message ?? 'payment failed');

      tx.sqlite.prepare('UPDATE sales_payments SET gateway_ref = ? WHERE id = ?').run(charge.provider_charge_id, paid.data.paymentId);
      tx.sqlite
        .prepare('UPDATE sales_gateway_charges SET status = ?, payment_id = ?, paid_at = ?, updated_at = ? WHERE id = ?')
        .run('paid', paid.data.paymentId, now.toISOString(), now.toISOString(), charge.id);

      return ok({
        charge: chargeById(tx.sqlite, charge.id) as ChargeRow,
        paymentId: paid.data.paymentId,
        summary: paid.data.summary,
        reconciled: true,
      });
    });
  } catch (error) {
    if (error instanceof Abort) {
      const raced = chargeById(sqlite, charge.id);
      if (raced?.status === 'paid') {
        return ok({ charge: raced, paymentId: raced.payment_id, summary: null, reconciled: false });
      }
      return fail(error.reason, error.message);
    }
    return fail('conflict', error instanceof Error ? error.message : 'callback reconciliation failed');
  }
}
