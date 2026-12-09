import type Database from 'better-sqlite3';
import type { StockPort } from '../../../core/ports/stock';
import { ok } from '../../../core/ports/result';
import { findLocation } from '../locations';
import { availabilityOf, consumeInTx, releaseInTx, reserveInTx } from '../reservations';
import { postMovement } from '../ledger';

/** WH-07: the only stock read other modules get. Missing level means zero. */
export function createStockPort(sqlite: Database.Database): StockPort {
  return {
    async getAvailability(productId, locationId) {
      if (!findLocation(sqlite, locationId)) return { ok: false, reason: 'conflict', message: `unknown location: ${locationId}` };
      return ok(availabilityOf(sqlite, productId, locationId));
    },
    reserve(input, tx) {
      return reserveInTx(tx, input);
    },
    release(reservationId, tx) {
      return releaseInTx(tx, reservationId);
    },
    consume(reservationId, tx) {
      return consumeInTx(tx, reservationId, 'system');
    },
    receive(input, tx) {
      const result = postMovement(tx, {
        productId: input.productId,
        locationId: input.locationId,
        delta: input.qty,
        reason: input.reason,
        sourceType: input.refType,
        sourceId: input.refId,
        idempotencyKey: input.idempotencyKey,
        actorUserId: 'system',
      });
      return result.ok ? ok(undefined) : result;
    },
  };
}
