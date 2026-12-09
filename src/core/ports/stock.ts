import type { PortResult } from './result';
import type { Tx } from './tx';

export interface StockAvailability {
  onHand: number;
  reserved: number;
  available: number;
}

export interface StockPort {
  getAvailability(productId: string, locationId: string): Promise<PortResult<StockAvailability>>;
  reserve(
    input: {
      refType: 'sales_order' | 'production_batch';
      refId: string;
      locationId: string;
      items: Array<{ productId: string; qty: number }>;
      idempotencyKey: string;
    },
    tx: Tx,
  ): Promise<PortResult<{ reservationId: string }>>;
  release(reservationId: string, tx: Tx): Promise<PortResult<void>>;
  consume(reservationId: string, tx: Tx): Promise<PortResult<void>>;
  receive(
    input: {
      productId: string;
      locationId: string;
      qty: number;
      reason: string;
      refType: string;
      refId: string;
      idempotencyKey: string;
    },
    tx: Tx,
  ): Promise<PortResult<void>>;
}
