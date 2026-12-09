import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { createParty } from '@/core/parties/parties';
import { createPartyPort } from '@/core/parties/ports';
import { createCatalogPort } from '@/core/parties/ports';
import { createOrder, getOrder, orderItems } from '@/modules/sales/orders';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
  });
  const kain = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
  const benang = createProduct(handle.sqlite, { sku: 'K-2', name: 'Benang', priceIdr: 20000, hppIdr: 12000 }, TS);
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  const supplier = createParty(handle.sqlite, { name: 'PT Tekstil', phone: '081200000201', type: 'supplier' }, TS).party;
  handle.sqlite
    .prepare('INSERT INTO sales_channels (id, name, type, fee_percent_bp, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)')
    .run('ch-shopee', 'Shopee', 'marketplace', 800, TS.toISOString(), TS.toISOString());
  const ports = { catalog: createCatalogPort(handle.sqlite), party: createPartyPort(handle.sqlite) };
  return { ...handle, kain, benang, party, supplier, ports };
}

test('the total equals lines minus discount, and fee and profit follow', async () => {
  const { sqlite, kain, benang, ports, cleanup } = fixture();
  try {
    const result = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: '081200000200' },
        channelId: 'ch-shopee',
        lines: [
          { productId: kain.id, qty: 2, discountIdr: 5000 },
          { productId: benang.id, qty: 1 },
        ],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;

    const expectedSubtotal = 2 * 50000 + 20000;
    const expectedTotal = expectedSubtotal - 5000;
    const expectedHpp = 2 * 30000 + 12000;
    const expectedFee = Math.round((expectedTotal * 800) / 10000);
    assert.deepEqual(
      [
        result.data.subtotalIdr,
        result.data.discountIdr,
        result.data.totalIdr,
        result.data.hppIdr,
        result.data.feeIdr,
        result.data.netProfitIdr,
      ],
      [expectedSubtotal, 5000, expectedTotal, expectedHpp, expectedFee, expectedTotal - expectedHpp - expectedFee],
    );

    const order = getOrder(sqlite, result.data.orderId);
    assert.equal(order?.total_idr, expectedTotal);
    assert.equal(order?.status, 'draft');
    assert.equal(order?.number, 'SO-0001');
    const items = orderItems(sqlite, result.data.orderId);
    assert.deepEqual(items.map((item) => [item.sku_snapshot, item.qty, item.unit_price_idr, item.unit_hpp_idr]), [
      ['K-1', 2, 50000, 30000],
      ['K-2', 1, 20000, 12000],
    ]);
    const outbox = sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'sales.order.created'").get() as {
      n: number;
    };
    assert.equal(outbox.n, 1);
  } finally {
    cleanup();
  }
});

test('the snapshot survives a catalog price change', async () => {
  const { sqlite, kain, ports, cleanup } = fixture();
  try {
    const result = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: '081200000200' },
        lines: [{ productId: kain.id, qty: 1 }],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;

    withTx(sqlite, (tx) => {
      tx.sqlite.prepare('UPDATE core_products SET price_idr = 99999, hpp_idr = 88888 WHERE id = ?').run(kain.id);
    });

    const item = orderItems(sqlite, result.data.orderId)[0];
    assert.equal(item.unit_price_idr, 50000);
    assert.equal(item.unit_hpp_idr, 30000);
    assert.equal(getOrder(sqlite, result.data.orderId)?.total_idr, 50000);
  } finally {
    cleanup();
  }
});

test('staff cannot override a price but the owner can', async () => {
  const { sqlite, kain, ports, cleanup } = fixture();
  try {
    const staff = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: '081200000200' },
        lines: [{ productId: kain.id, qty: 1, unitPriceIdr: 45000 }],
        actorUserId: 'staff-1',
        actorRole: 'staff',
      },
      TS,
    );
    assert.equal(staff.ok, false);
    if (!staff.ok) {
      assert.equal(staff.reason, 'conflict');
      assert.match(staff.message ?? '', /owner/);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_orders').get() as { n: number }).n, 0);

    const owner = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: '081200000200' },
        lines: [{ productId: kain.id, qty: 1, unitPriceIdr: 45000 }],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(owner.ok, true);
    if (owner.ok) assert.equal(owner.data.totalIdr, 45000);
    assert.equal(orderItems(sqlite, owner.ok ? owner.data.orderId : '').length, 1);
  } finally {
    cleanup();
  }
});

test('zero and negative quantities and oversized discounts are rejected', async () => {
  const { sqlite, kain, ports, cleanup } = fixture();
  try {
    for (const qty of [0, -1, 1.5]) {
      const result = await createOrder(
        sqlite,
        ports,
        {
          party: { phone: '081200000200' },
          lines: [{ productId: kain.id, qty }],
          actorUserId: 'owner-1',
          actorRole: 'owner',
        },
        TS,
      );
      assert.equal(result.ok, false);
    }
    const discount = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: '081200000200' },
        lines: [{ productId: kain.id, qty: 1, discountIdr: 50001 }],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(discount.ok, false);
    if (!discount.ok) assert.match(discount.message ?? '', /discount exceeds/);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_orders').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('party and product resolve through ports', async () => {
  const { sqlite, kain, supplier, ports, cleanup } = fixture();
  try {
    const noParty = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: '081299999999' },
        lines: [{ productId: kain.id, qty: 1 }],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(noParty.ok, false);
    if (!noParty.ok) assert.match(noParty.message ?? '', /party not found/);

    const wrongType = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: '081200000201' },
        lines: [{ productId: kain.id, qty: 1 }],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(wrongType.ok, false);
    assert.equal(supplier.type, 'supplier');

    const unknownProduct = await createOrder(
      sqlite,
      ports,
      {
        party: { phone: '081200000200' },
        lines: [{ productId: 'nope', qty: 1 }],
        actorUserId: 'owner-1',
        actorRole: 'owner',
      },
      TS,
    );
    assert.equal(unknownProduct.ok, false);
    if (!unknownProduct.ok) assert.match(unknownProduct.message ?? '', /product unavailable/);
  } finally {
    cleanup();
  }
});

test('order numbers allocate once each', async () => {
  const { sqlite, kain, ports, cleanup } = fixture();
  try {
    const numbers: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const result = await createOrder(
        sqlite,
        ports,
        {
          party: { phone: '081200000200' },
          lines: [{ productId: kain.id, qty: 1 }],
          actorUserId: 'owner-1',
          actorRole: 'owner',
        },
        TS,
      );
      assert.equal(result.ok, true);
      if (result.ok) numbers.push(result.data.number);
    }
    assert.deepEqual(numbers, ['SO-0001', 'SO-0002', 'SO-0003']);
  } finally {
    cleanup();
  }
});
