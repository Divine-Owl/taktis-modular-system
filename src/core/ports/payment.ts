import type { PortResult } from './result';
import type { Tx } from './tx';

export interface PaymentPort {
  createCharge(
    input: { orderId: string; amountIdr: number; idempotencyKey: string },
    tx: Tx,
  ): Promise<PortResult<{ chargeId: string; redirectUrl: string }>>;
  verifyCallback(input: {
    headers: Record<string, string>;
    rawBody: string;
  }): Promise<PortResult<{ chargeId: string; orderId: string; paid: boolean; amountIdr: number }>>;
  refund(
    input: { chargeId: string; amountIdr: number; idempotencyKey: string },
    tx: Tx,
  ): Promise<PortResult<{ refundId: string }>>;
}
