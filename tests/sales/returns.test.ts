import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createParty } from '@/core/parties/parties';
import { createProduct } from '@/core/catalog/catalog';
import { setLicenseState } from '@/core/license/license';
import { ok } from '@/core/ports/result';
import type { StockPort } from '@/core/ports/stock';
import { getOrder } from '@/modules/sales/orders';
import { createReturn, listReturns, returnedQty } from '@/modules/sales/returns';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');
const LOCATION = 'loc-1';

function license(addons: string[]): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-test',
      modules: ['warehouse', 'sales'],
      addons,
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

function fixture(addons: string[] = ['SL-09']) {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
    addons,
  });
  const product = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  const orderId = 'o-1';
  handle.sqlite
    .prepare(
      `INSERT INTO sales_orders
        (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, location_id, created_by, created_at, updated_at, fulfilled_at)
       VALUES (?, 'SO-0001', ?, 'fulfilled', 100000, 100000, 0, ?, 'owner-1', ?, ?, ?)`,
    )
    .run(orderId, party.id, LOCATION, TS.toISOString(), TS.toISOString(), TS.toISOString());
  const itemId = 'oi-1';
  handle.sqlite
    .prepare(
      `INSERT INTO sales_order_items
        (id, order_id, product_id, sku_snapshot, name_snapshot, qty, unit_price_idr, unit_hpp_idr, discount_idr, line_total_idr, price_overridden)
       VALUES (?, ?, ?, 'K-1', 'Kain', 10, 10000, 6000, 0, 100000, 0)`,
    )
    .run(itemId, orderId, product.id);
  return { ...handle, product, party, orderId, itemId };
}

function stock(seen: Array<{ productId: string; qty: number; locationId: string; reason: string }>): StockPort {
  return {
    async getAvailability() {
      return ok({ onHand: 20, reserved: 0, available: 20 });
    },
    reserve() {
      return ok({ reservationId: 'r-1' });
    },
    release() {
      return ok(undefined);
    },
    consume() {
      return ok(undefined);
    },
    receive(input) {
      seen.push({
        productId: input.productId,
        qty: input.qty,
        locationId: input.locationId,
        reason: input.reason,
      });
      return ok(undefined);
    },
  };
}

test('off: an unlicensed install has no returns table and refuses a return', () => {
  license([]);
  const { sqlite, orderId, itemId, cleanup } = fixture([]);
  try {
    const tables = (
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.equal(tables.includes('sales_returns'), false);
    assert.equal(tables.includes('sales_return_items'), false);

    const result = createReturn(
      sqlite,
      { orderId, lines: [{ orderItemId: itemId, qty: 1 }], reason: 'rusak', idempotencyKey: 'ret-1', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'unavailable');
  } finally {
    cleanup();
  }
});

test('on: a return records lines and refund and leaves the order fulfilled', () => {
  license(['SL-09']);
  const { sqlite, orderId, itemId, cleanup } = fixture();
  try {
    const result = createReturn(
      sqlite,
      {
        orderId,
        lines: [{ orderItemId: itemId, qty: 2, refundIdr: 20000 }],
        reason: 'barang rusak',
        idempotencyKey: 'ret-1',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.created, true);
    assert.equal(result.data.return.number, 'RET-0001');
    assert.equal(result.data.return.refund_idr, 20000);
    assert.equal(result.data.return.stock_returned, 0);
    assert.equal(result.data.items.length, 1);
    assert.equal(result.data.items[0].qty, 2);
    assert.equal(getOrder(sqlite, orderId)?.status, 'fulfilled');
    assert.equal(returnedQty(sqlite, orderId).get(itemId), 2);
    assert.equal(listReturns(sqlite, orderId).length, 1);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_audit_logs WHERE action = 'sales.return.created'").get() as {
        n: number;
      }).n,
      1,
    );
  } finally {
    cleanup();
  }
});

test('a resellable line returns stock through the port, a plain line does not', () => {
  license(['SL-09']);
  const { sqlite, orderId, itemId, cleanup } = fixture();
  try {
    const seen: Array<{ productId: string; qty: number; locationId: string; reason: string }> = [];
    const plain = createReturn(
      sqlite,
      {
        orderId,
        lines: [{ orderItemId: itemId, qty: 1 }],
        reason: 'salah ukuran',
        idempotencyKey: 'ret-plain',
        actorUserId: 'owner-1',
        stock: { port: stock(seen) },
      },
      TS,
    );
    assert.equal(plain.ok, true, plain.ok ? '' : plain.message);
    assert.equal(seen.length, 0);

    const resellable = createReturn(
      sqlite,
      {
        orderId,
        lines: [{ orderItemId: itemId, qty: 3, resellable: true }],
        reason: 'kembali',
        idempotencyKey: 'ret-stock',
        actorUserId: 'owner-1',
        stock: { port: stock(seen) },
      },
      TS,
    );
    assert.equal(resellable.ok, true, resellable.ok ? '' : resellable.message);
    if (!resellable.ok) return;
    assert.equal(resellable.data.return.stock_returned, 1);
    assert.equal(resellable.data.return.location_id, LOCATION);
    assert.deepEqual(seen, [{ productId: resellable.data.items[0].product_id, qty: 3, locationId: LOCATION, reason: 'sales_return' }]);

    const noPort = createReturn(
      sqlite,
      {
        orderId,
        lines: [{ orderItemId: itemId, qty: 1, resellable: true }],
        reason: 'kembali',
        idempotencyKey: 'ret-no-port',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(noPort.ok, false);
    if (!noPort.ok) assert.equal(noPort.reason, 'unavailable');
  } finally {
    cleanup();
  }
});

test('a double submit returns the stored return and writes once', () => {
  license(['SL-09']);
  const { sqlite, orderId, itemId, cleanup } = fixture();
  try {
    const input = {
      orderId,
      lines: [{ orderItemId: itemId, qty: 4, refundIdr: 40000 }],
      reason: 'retur',
      idempotencyKey: 'ret-same',
      actorUserId: 'owner-1',
    };
    const first = createReturn(sqlite, input, TS);
    const second = createReturn(sqlite, input, TS);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(second.data.created, false);
    assert.equal(second.data.return.id, first.data.return.id);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_returns').get() as { n: number }).n, 1);
  } finally {
    cleanup();
  }
});

test('a return past the sold quantity or against a non-fulfilled order is refused', () => {
  license(['SL-09']);
  const { sqlite, orderId, itemId, cleanup } = fixture();
  try {
    const tooMany = createReturn(
      sqlite,
      { orderId, lines: [{ orderItemId: itemId, qty: 11 }], reason: 'x', idempotencyKey: 'ret-big', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(tooMany.ok, false);

    assert.equal(
      createReturn(
        sqlite,
        { orderId, lines: [{ orderItemId: 'oi-x', qty: 1 }], reason: 'x', idempotencyKey: 'ret-x', actorUserId: 'owner-1' },
        TS,
      ).ok,
      false,
    );

    sqlite.prepare("UPDATE sales_orders SET status = 'paid' WHERE id = ?").run(orderId);
    const notFulfilled = createReturn(
      sqlite,
      { orderId, lines: [{ orderItemId: itemId, qty: 1 }], reason: 'x', idempotencyKey: 'ret-paid', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(notFulfilled.ok, false);
    if (!notFulfilled.ok) assert.match(notFulfilled.message ?? '', /fulfilled/);
  } finally {
    cleanup();
  }
});
