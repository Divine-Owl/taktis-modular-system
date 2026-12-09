import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentPort } from '../ports/payment';
import { fail, ok, type PortResult } from '../ports/result';

export interface GatewayOptions {
  /** Shared HMAC secret between the provider and Core. */
  secret: string;
  /** Checkout base URL used to build the redirect. */
  baseUrl?: string;
}

/** The header the provider sends with every callback. */
export const SIGNATURE_HEADER = 'x-gateway-signature';

export function signCallback(rawBody: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

export function verifyCallbackSignature(rawBody: string, header: string | undefined, secret: string): boolean {
  if (!secret || !header) return false;
  const expected = Buffer.from(signCallback(rawBody, secret), 'utf8');
  const actual = Buffer.from(header, 'utf8');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

interface CallbackShape {
  chargeId: string;
  orderId: string;
  paid: boolean;
  amountIdr: number;
}

function parseCallback(payload: unknown): CallbackShape | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const row = payload as Record<string, unknown>;
  if (typeof row.chargeId !== 'string' || row.chargeId === '') return null;
  if (typeof row.orderId !== 'string' || row.orderId === '') return null;
  if (typeof row.paid !== 'boolean') return null;
  if (typeof row.amountIdr !== 'number' || !Number.isInteger(row.amountIdr) || row.amountIdr <= 0) return null;
  return { chargeId: row.chargeId, orderId: row.orderId, paid: row.paid, amountIdr: row.amountIdr };
}

/**
 * SL-07: the local payment adapter. No network call: a charge id is derived
 * from the order and idempotency key, and a callback is accepted only when its
 * HMAC matches the shared secret. A real provider adapter replaces this file
 * without touching the sales module.
 */
export function createPaymentPort(options: GatewayOptions): PaymentPort {
  const base = options.baseUrl ?? 'https://gateway.local/pay';

  return {
    createCharge(input, tx): PortResult<{ chargeId: string; redirectUrl: string }> {
      if (tx.depth < 0) return fail('conflict', 'charge needs a transaction');
      if (!Number.isInteger(input.amountIdr) || input.amountIdr <= 0) {
        return fail('conflict', 'charge amount must be a positive integer');
      }
      if (input.idempotencyKey.trim() === '') return fail('conflict', 'an idempotency key is required');
      const digest = createHash('sha256')
        .update(`${input.orderId}:${input.idempotencyKey}:${input.amountIdr}`)
        .digest('hex')
        .slice(0, 24);
      const chargeId = `ch_${digest}`;
      return ok({ chargeId, redirectUrl: `${base}/${chargeId}` });
    },

    async verifyCallback(input): Promise<
      PortResult<{ chargeId: string; orderId: string; paid: boolean; amountIdr: number }>
    > {
      const header = input.headers[SIGNATURE_HEADER] ?? input.headers[SIGNATURE_HEADER.toUpperCase()];
      if (!verifyCallbackSignature(input.rawBody, header, options.secret)) {
        return fail('conflict', 'callback signature is invalid');
      }
      let payload: unknown;
      try {
        payload = JSON.parse(input.rawBody);
      } catch {
        return fail('conflict', 'callback body is not JSON');
      }
      const parsed = parseCallback(payload);
      if (!parsed) return fail('conflict', 'callback body is malformed');
      return ok(parsed);
    },

    refund(input, tx): PortResult<{ refundId: string }> {
      if (tx.depth < 0) return fail('conflict', 'refund needs a transaction');
      if (input.chargeId === '') return fail('conflict', 'charge id is required');
      if (!Number.isInteger(input.amountIdr) || input.amountIdr <= 0) {
        return fail('conflict', 'refund amount must be a positive integer');
      }
      const digest = createHash('sha256')
        .update(`${input.chargeId}:${input.idempotencyKey}:${input.amountIdr}`)
        .digest('hex')
        .slice(0, 24);
      return ok({ refundId: `rf_${digest}` });
    },
  };
}
