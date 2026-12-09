import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import type { EventBus } from '@/core/events/bus';
import { createMessagingPort } from '@/core/messaging/messaging';
import { createParty } from '@/core/parties/parties';
import { ok } from '@/core/ports/result';
import type { LocationPort } from '@/core/ports/location';
import type { StockPort } from '@/core/ports/stock';
import { createLocationPort } from '@/modules/warehouse/ports/location';
import { createStockPort } from '@/modules/warehouse/ports/stock';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { postMovement } from '@/modules/warehouse/ledger';
import { confirmOrder } from '@/modules/sales/confirm';
import { getOrder, orderItems } from '@/modules/sales/orders';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'warehouse', dir: WH_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
  });
  const product = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  withTx(handle.sqlite, (tx) =>
    postMovement(
      tx,
      {
        productId: product.id,
        locationId: DEFAULT_LOCATION_ID,
        delta: 10,
        reason: 'opening',
        sourceType: 'test',
        sourceId: 't',
        idempotencyKey: 'open',
        actorUserId: 'owner-1',
      },
      TS,
    ),
  );
  let seq = 0;
  const order = (qty: number, status = 'draft'): string => {
    const id = `o-${seq++}`;
    handle.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'owner-1', ?, ?)`,
      )
      .run(id, `SO-${String(seq).padStart(4, '0')}`, party.id, status, 50000 * qty, 50000 * qty, 20000 * qty, TS.toISOString(), TS.toISOString());
    handle.sqlite
      .prepare(
        `INSERT INTO sales_order_items
          (id, order_id, product_id, sku_snapshot, name_snapshot, qty, unit_price_idr, unit_hpp_idr, discount_idr, line_total_idr)
         VALUES (?, ?, ?, 'K-1', 'Kain', ?, 50000, 30000, 0, ?)`,
      )
      .run(`i-${seq}`, id, product.id, qty, 50000 * qty);
    return id;
  };
  return { ...handle, product, party, order };
}

function portsOf(sqlite: ReturnType<typeof fixture>['sqlite'], bus?: EventBus) {
  return {
    location: createLocationPort(sqlite),
    stock: createStockPort(sqlite),
    messaging: createMessagingPort(sqlite, { now: () => TS }),
    bus,
  };
}

function busSpy() {
  const events: string[] = [];
  const bus: EventBus = {
    on: () => () => {},
    emit: async (envelope) => {
      events.push(envelope.event);
    },
    handlerCount: () => 0,
  };
  return { bus, events };
}

test('confirm reserves stock, flips the status, and queues one WhatsApp row', async () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const { bus, events } = busSpy();
    const id = order(3);
    const result = await confirmOrder(sqlite, portsOf(sqlite, bus), { orderId: id, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.status, 'confirmed');
    assert.equal(result.data.locationId, DEFAULT_LOCATION_ID);
    assert.equal(result.data.stockVerified, true);
    assert.ok(result.data.reservationId);

    const row = getOrder(sqlite, id);
    assert.equal(row?.status, 'confirmed');
    assert.equal(row?.reservation_id, result.data.reservationId);
    assert.equal(row?.confirmed_at, TS.toISOString());

    const level = sqlite.prepare('SELECT reserved FROM wh_stock_levels WHERE product_id = ?').get(orderItems(sqlite, id)[0].product_id) as {
      reserved: number;
    };
    assert.equal(level.reserved, 3);

    const outbox = sqlite.prepare('SELECT event, target FROM core_outbox').all() as Array<{ event: string; target: string }>;
    assert.deepEqual(outbox, [{ event: 'messaging.send', target: 'whatsapp' }]);
    assert.deepEqual(events, ['sales.order.confirmed']);
  } finally {
    cleanup();
  }
});

test('a second confirm returns the stored result and deducts once', async () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(4);
    const first = await confirmOrder(sqlite, portsOf(sqlite), { orderId: id, actorUserId: 'owner-1' }, TS);
    const second = await confirmOrder(sqlite, portsOf(sqlite), { orderId: id, actorUserId: 'owner-1' }, TS);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.deepEqual(second.data, first.data);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number }).n, 1);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'messaging.send'").get() as { n: number }).n, 1);
    const level = sqlite.prepare('SELECT reserved FROM wh_stock_levels').get() as { reserved: number };
    assert.equal(level.reserved, 4);
  } finally {
    cleanup();
  }
});

test('insufficient stock aborts the whole transaction', async () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(20);
    const result = await confirmOrder(sqlite, portsOf(sqlite), { orderId: id, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'conflict');
      assert.match(result.message ?? '', /insufficient stock/);
    }
    assert.equal(getOrder(sqlite, id)?.status, 'draft');
    assert.equal(getOrder(sqlite, id)?.reservation_id, null);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number }).n, 0);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_outbox').get() as { n: number }).n, 0);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_audit_logs').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('without Warehouse the order confirms with stock_verified=false', async () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(3);
    const result = await confirmOrder(
      sqlite,
      { messaging: createMessagingPort(sqlite, { now: () => TS }) },
      { orderId: id, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.stockVerified, false);
    assert.equal(result.data.reservationId, null);
    assert.equal(result.data.locationId, null);
    assert.equal(getOrder(sqlite, id)?.stock_verified, 0);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('a stock port failure maps to a typed error and rolls back', async () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(2);
    const stock: StockPort = {
      async getAvailability() {
        return ok({ onHand: 0, reserved: 0, available: 0 });
      },
      reserve: () => ({ ok: false, reason: 'unavailable', message: 'warehouse offline' }),
      release: () => ok(undefined),
      consume: () => ok(undefined),
      receive: () => ok(undefined),
    };
    const location: LocationPort = {
      async default() {
        return ok({ locationId: DEFAULT_LOCATION_ID, name: 'Gudang Utama' });
      },
      async list() {
        return ok([]);
      },
    };
    const result = await confirmOrder(sqlite, { location, stock }, { orderId: id, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'unavailable');
      assert.match(result.message ?? '', /warehouse offline/);
    }
    assert.equal(getOrder(sqlite, id)?.status, 'draft');
  } finally {
    cleanup();
  }
});

test('a cancelled order cannot be confirmed', async () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(1, 'cancelled');
    const result = await confirmOrder(sqlite, portsOf(sqlite), { orderId: id, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message ?? '', /cancelled/);
  } finally {
    cleanup();
  }
});
