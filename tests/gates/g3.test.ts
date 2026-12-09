import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import type { EventBus } from '@/core/events/bus';
import { createMessagingPort } from '@/core/messaging/messaging';
import { mergeParties } from '@/core/parties/merge';
import { clearPartyMergePorts, registerPartyMergePort } from '@/core/parties/merge-registry';
import { createParty } from '@/core/parties/parties';
import { createPartyPort, createCatalogPort } from '@/core/parties/ports';
import { confirmOrder } from '@/modules/sales/confirm';
import { createOrder } from '@/modules/sales/orders';
import { salesPartyMergePort } from '@/modules/sales/ports/party-merge';
import { createOrderPort } from '@/modules/sales/ports/order';
import { byChannel, byProduct, salesTotals } from '@/modules/sales/reports';
import { ALLOWED_TRANSITIONS, canTransition, transitionOrder } from '@/modules/sales/status';
import type { OrderStatus } from '@/modules/sales/schema';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { postMovement } from '@/modules/warehouse/ledger';
import { createLocationPort } from '@/modules/warehouse/ports/location';
import { createStockPort } from '@/modules/warehouse/ports/stock';
import { warehousePartyMergePort } from '@/modules/warehouse/ports/party-merge';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');
const STATES: OrderStatus[] = ['draft', 'confirmed', 'paid', 'fulfilled', 'cancelled'];

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'warehouse', dir: WH_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
  });
  const kain = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
  const customer = createParty(handle.sqlite, { name: 'Budi', phone: '081200000300', type: 'customer' }, TS).party;
  const target = createParty(handle.sqlite, { name: 'Budi Baru', phone: '081200000301', type: 'customer' }, TS).party;
  withTx(handle.sqlite, (tx) =>
    postMovement(
      tx,
      {
        productId: kain.id,
        locationId: DEFAULT_LOCATION_ID,
        delta: 40,
        reason: 'opening',
        sourceType: 'gate',
        sourceId: 'g',
        idempotencyKey: 'open',
        actorUserId: 'owner-1',
      },
      TS,
    ),
  );
  const ports = { catalog: createCatalogPort(handle.sqlite), party: createPartyPort(handle.sqlite) };
  return { ...handle, kain, customer, target, ports };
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

test('double confirmation reserves once and pays nothing twice', async () => {
  const { sqlite, kain, customer, ports, cleanup } = fixture();
  try {
    const { bus, events } = busSpy();
    const created = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: customer.phone ?? '' },
        lines: [{ productId: kain.id, qty: 5 }],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(created.ok, true, created.ok ? '' : created.message);
    if (!created.ok) return;

    const first = await confirmOrder(
      sqlite,
      { location: createLocationPort(sqlite), stock: createStockPort(sqlite), messaging: createMessagingPort(sqlite, { now: () => TS }), bus },
      { orderId: created.data.orderId, actorUserId: 'owner-1' },
      TS,
    );
    const second = await confirmOrder(
      sqlite,
      { location: createLocationPort(sqlite), stock: createStockPort(sqlite), messaging: createMessagingPort(sqlite, { now: () => TS }), bus },
      { orderId: created.data.orderId, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.deepEqual(second.data, first.data);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number }).n, 1);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'messaging.send'").get() as { n: number }).n, 1);
    assert.deepEqual(events, ['sales.order.confirmed']);
    assert.equal((sqlite.prepare('SELECT reserved FROM wh_stock_levels').get() as { reserved: number }).reserved, 5);
  } finally {
    cleanup();
  }
});

test('Sales confirms without Warehouse and verifies no stock', async () => {
  const { sqlite, kain, customer, ports, cleanup } = fixture();
  try {
    const created = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: customer.phone ?? '' },
        lines: [{ productId: kain.id, qty: 3 }],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const confirmed = await confirmOrder(
      sqlite,
      { messaging: createMessagingPort(sqlite, { now: () => TS }) },
      { orderId: created.data.orderId, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(confirmed.ok, true, confirmed.ok ? '' : confirmed.message);
    if (!confirmed.ok) return;
    assert.equal(confirmed.data.stockVerified, false);
    assert.equal(confirmed.data.reservationId, null);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number }).n, 0);

    const status = await createOrderPort(sqlite).getStatus(created.data.orderId);
    assert.equal(status.ok, true);
    if (status.ok) {
      assert.equal(status.data.status, 'confirmed');
      assert.equal(status.data.paid, false);
    }
  } finally {
    cleanup();
  }
});

test('a real Core merge repoints Sales and Warehouse rows together', async () => {
  const { sqlite, kain, customer, target, ports, cleanup } = fixture();
  try {
    clearPartyMergePorts();
    registerPartyMergePort('warehouse', warehousePartyMergePort);
    registerPartyMergePort('sales', salesPartyMergePort);

    const created = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: customer.phone ?? '' },
        lines: [{ productId: kain.id, qty: 2 }],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const merged = mergeParties(sqlite, { fromId: customer.id, toId: target.id, actorUserId: 'owner-1' }, { now: TS });
    assert.equal(merged.merged, true);
    assert.equal(merged.candidatesMerged, 1);

    const order = sqlite.prepare('SELECT party_id FROM sales_orders WHERE id = ?').get(created.data.orderId) as {
      party_id: string;
    };
    assert.equal(order.party_id, target.id);

    const again = mergeParties(sqlite, { fromId: customer.id, toId: target.id, actorUserId: 'owner-1' }, { now: TS });
    assert.deepEqual(again, { merged: false, candidatesMerged: 0 });
    const still = sqlite.prepare('SELECT party_id FROM sales_orders WHERE id = ?').get(created.data.orderId) as {
      party_id: string;
    };
    assert.equal(still.party_id, target.id);
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});

test('the full status matrix behaves as documented', () => {
  const { sqlite, customer, cleanup } = fixture();
  try {
    const insert = sqlite.prepare(
      `INSERT INTO sales_orders
        (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1000, 1000, 0, 'owner-1', ?, ?)`,
    );
    let seq = 0;
    for (const from of STATES) {
      for (const to of STATES) {
        const id = `m-${seq++}`;
        insert.run(id, `SO-M${seq}`, customer.id, from, TS.toISOString(), TS.toISOString());
        const result = transitionOrder(
          sqlite,
          { orderId: id, to, actorUserId: 'owner-1', reason: to === 'cancelled' ? 'gate' : null },
          TS,
        );
        assert.equal(result.ok, canTransition(from, to), `${from} -> ${to}`);
      }
    }
    assert.deepEqual(ALLOWED_TRANSITIONS.fulfilled, []);
    assert.deepEqual(ALLOWED_TRANSITIONS.cancelled, []);
  } finally {
    cleanup();
  }
});

test('the report reconciles with the order list and the payment rows', async () => {
  const { sqlite, kain, customer, ports, cleanup } = fixture();
  try {
    const { sqlite: db } = { sqlite };
    const ids: string[] = [];
    for (const qty of [2, 1, 4]) {
      const created = await createOrder(
        db,
        ports,
        {
          party: { phone: customer.phone ?? '' },
          lines: [{ productId: kain.id, qty }],
          actorUserId: 'owner-1',
          actorRole: 'owner',
        },
        TS,
      );
      assert.equal(created.ok, true);
      if (!created.ok) return;
      ids.push(created.data.orderId);
      const confirmed = await confirmOrder(
        db,
        { location: createLocationPort(db), stock: createStockPort(db) },
        { orderId: created.data.orderId, actorUserId: 'owner-1' },
        TS,
      );
      assert.equal(confirmed.ok, true);
      const total = (db.prepare('SELECT total_idr FROM sales_orders WHERE id = ?').get(created.data.orderId) as {
        total_idr: number;
      }).total_idr;
      db.prepare("UPDATE sales_orders SET status = 'paid', paid_at = ? WHERE id = ?").run(TS.toISOString(), created.data.orderId);
      db.prepare(
        `INSERT INTO sales_payments (id, order_id, method, amount_idr, paid_at, recorded_by, created_at)
         VALUES (?, ?, 'transfer', ?, ?, 'owner-1', ?)`,
      ).run(`pay-${created.data.orderId}`, created.data.orderId, total, TS.toISOString(), TS.toISOString());
    }

    const totals = salesTotals(db);
    assert.equal(totals.orders, 3);
    const rows = db.prepare('SELECT total_idr, hpp_idr, fee_idr, net_profit_idr FROM sales_orders').all() as Array<{
      total_idr: number;
      hpp_idr: number;
      fee_idr: number;
      net_profit_idr: number;
    }>;
    assert.equal(
      rows.reduce((sum, row) => sum + row.total_idr, 0),
      totals.revenueIdr,
    );
    assert.equal(
      rows.reduce((sum, row) => sum + row.net_profit_idr, 0),
      totals.marginIdr,
    );
    assert.equal(
      byProduct(db).reduce((sum, row) => sum + row.revenueIdr, 0),
      totals.revenueIdr,
    );
    assert.equal(
      byChannel(db).reduce((sum, row) => sum + row.revenueIdr, 0),
      totals.revenueIdr,
    );

    const statuses = ids.map((id) => createOrderPort(db).getStatus(id));
    const resolved = await Promise.all(statuses);
    assert.equal(resolved.every((entry) => entry.ok && entry.data.paid && entry.data.fulfilled === false), true);
  } finally {
    cleanup();
  }
});
