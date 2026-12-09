import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { createParty } from '@/core/parties/parties';
import { bookedOrders, byChannel, byProduct, reportCsv, salesTotals } from '@/modules/sales/reports';
import { getOrder } from '@/modules/sales/orders';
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
  handle.sqlite
    .prepare('INSERT INTO sales_channels (id, name, type, fee_percent_bp, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)')
    .run('ch-shopee', 'Shopee', 'marketplace', 800, TS.toISOString(), TS.toISOString());

  let seq = 0;
  const order = (input: {
    status?: string;
    paidAt?: Date;
    channelId?: string | null;
    lines: Array<{ productId: string; sku: string; name: string; qty: number; priceIdr: number; hppIdr: number }>;
  }) => {
    const id = `o-${seq++}`;
    const subtotal = input.lines.reduce((sum, line) => sum + line.priceIdr * line.qty, 0);
    const hpp = input.lines.reduce((sum, line) => sum + line.hppIdr * line.qty, 0);
    const fee = input.channelId ? Math.round((subtotal * 800) / 10000) : 0;
    const paidAt = (input.paidAt ?? TS).toISOString();
    handle.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, channel_id, status, subtotal_idr, discount_idr, fee_idr, hpp_idr, total_idr,
           net_profit_idr, created_by, created_at, updated_at, paid_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'owner-1', ?, ?, ?)`,
      )
      .run(
        id,
        `SO-${String(seq).padStart(4, '0')}`,
        party.id,
        input.channelId ?? null,
        input.status ?? 'paid',
        subtotal,
        fee,
        hpp,
        subtotal,
        subtotal - hpp - fee,
        paidAt,
        paidAt,
        input.status === 'paid' || input.status === 'fulfilled' ? paidAt : null,
      );
    for (const line of input.lines) {
      handle.sqlite
        .prepare(
          `INSERT INTO sales_order_items
            (id, order_id, product_id, sku_snapshot, name_snapshot, qty, unit_price_idr, unit_hpp_idr, discount_idr, line_total_idr)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .run(
          `i-${id}-${line.sku}`,
          id,
          line.productId,
          line.sku,
          line.name,
          line.qty,
          line.priceIdr,
          line.hppIdr,
          line.priceIdr * line.qty,
        );
    }
    return id;
  };
  return { ...handle, kain, benang, party, order };
}

function seededSales() {
  const fixtureResult = fixture();
  const { kain, benang, order } = fixtureResult;
  const first = order({
    channelId: 'ch-shopee',
    paidAt: new Date('2026-12-01T00:00:00.000Z'),
    lines: [
      { productId: kain.id, sku: 'K-1', name: 'Kain', qty: 2, priceIdr: 50000, hppIdr: 30000 },
      { productId: benang.id, sku: 'K-2', name: 'Benang', qty: 1, priceIdr: 20000, hppIdr: 12000 },
    ],
  });
  const second = order({
    status: 'fulfilled',
    paidAt: new Date('2026-12-02T00:00:00.000Z'),
    lines: [{ productId: kain.id, sku: 'K-1', name: 'Kain', qty: 1, priceIdr: 50000, hppIdr: 30000 }],
  });
  order({
    status: 'confirmed',
    paidAt: new Date('2026-12-03T00:00:00.000Z'),
    lines: [{ productId: kain.id, sku: 'K-1', name: 'Kain', qty: 9, priceIdr: 50000, hppIdr: 30000 }],
  });
  order({
    status: 'cancelled',
    paidAt: new Date('2026-12-04T00:00:00.000Z'),
    lines: [{ productId: kain.id, sku: 'K-1', name: 'Kain', qty: 7, priceIdr: 50000, hppIdr: 30000 }],
  });
  return { ...fixtureResult, first, second };
}

test('revenue counts paid and fulfilled orders only', () => {
  const { sqlite, first, second, cleanup } = seededSales();
  try {
    const totals = salesTotals(sqlite);
    assert.equal(totals.orders, 2);
    const firstOrder = getOrder(sqlite, first);
    const secondOrder = getOrder(sqlite, second);
    assert.equal(totals.revenueIdr, (firstOrder?.total_idr ?? 0) + (secondOrder?.total_idr ?? 0));
    assert.equal(totals.revenueIdr, 120000 + 50000);
  } finally {
    cleanup();
  }
});

test('margin equals revenue minus HPP minus channel fee', () => {
  const { sqlite, cleanup } = seededSales();
  try {
    const totals = salesTotals(sqlite);
    assert.equal(totals.hppIdr, 72000 + 30000);
    assert.equal(totals.feeIdr, 9600);
    assert.equal(totals.marginIdr, 58400);
    assert.equal(totals.marginIdr, totals.revenueIdr - totals.hppIdr - totals.feeIdr);
  } finally {
    cleanup();
  }
});

test('refunds are absent from the base', () => {
  const { sqlite, cleanup } = seededSales();
  try {
    assert.deepEqual(sqlite.prepare("SELECT COUNT(*) AS n FROM sales_orders WHERE status = 'returned'").get(), { n: 0 });
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'sales_%'")
      .all() as Array<{ name: string }>;
    assert.equal(tables.some((table) => /refund|return/i.test(table.name)), false);
    const totals = salesTotals(sqlite);
    assert.equal(totals.orders, 2);
    assert.equal(totals.revenueIdr, 170000);
  } finally {
    cleanup();
  }
});

test('the product and channel breakdown reconcile with the totals', () => {
  const { sqlite, cleanup } = seededSales();
  try {
    const totals = salesTotals(sqlite);
    const products = byProduct(sqlite);
    assert.equal(
      products.reduce((sum, row) => sum + row.revenueIdr, 0),
      totals.revenueIdr,
    );
    assert.equal(
      products.reduce((sum, row) => sum + row.hppIdr, 0),
      totals.hppIdr,
    );
    assert.deepEqual(
      products.map((row) => [row.sku, row.qty, row.marginIdr]),
      [
        ['K-1', 3, 60000],
        ['K-2', 1, 8000],
      ],
    );

    const channels = byChannel(sqlite);
    assert.equal(
      channels.reduce((sum, row) => sum + row.revenueIdr, 0),
      totals.revenueIdr,
    );
    assert.deepEqual(
      channels.map((row) => [row.name, row.orders, row.feeIdr]),
      [
        ['Shopee', 1, 9600],
        ['Tanpa kanal', 1, 0],
      ],
    );
  } finally {
    cleanup();
  }
});

test('the CSV matches the totals and the order list reconciles', () => {
  const { sqlite, cleanup } = seededSales();
  try {
    const totals = salesTotals(sqlite);
    const products = byProduct(sqlite);
    const csv = reportCsv(totals, products);
    const lines = csv.split('\n');
    assert.equal(lines[0], 'scope,sku,name,qty,revenue_idr,hpp_idr,margin_idr');
    assert.equal(lines[1], `total,,,,${totals.revenueIdr},${totals.hppIdr},${totals.marginIdr}`);
    const productLines = lines.slice(2);
    assert.equal(productLines.length, products.length);
    const csvRevenue = productLines.reduce((sum, line) => sum + Number(line.split(',')[4]), 0);
    const csvMargin = productLines.reduce((sum, line) => sum + Number(line.split(',')[6]), 0);
    assert.equal(csvRevenue, totals.revenueIdr);
    assert.equal(csvMargin, products.reduce((sum, row) => sum + row.marginIdr, 0));
    assert.equal(csvMargin, totals.revenueIdr - totals.hppIdr);

    const booked = bookedOrders(sqlite);
    assert.equal(booked.length, totals.orders);
    assert.equal(
      booked.reduce((sum, order) => sum + order.total_idr, 0),
      totals.revenueIdr,
    );
    assert.deepEqual(
      booked.map((order) => order.number),
      ['SO-0002', 'SO-0001'],
    );
  } finally {
    cleanup();
  }
});

test('a date range narrows the report to paid_at', () => {
  const { sqlite, cleanup } = seededSales();
  try {
    const narrow = salesTotals(sqlite, { from: '2026-12-02T00:00:00.000Z', to: '2026-12-03T00:00:00.000Z' });
    assert.equal(narrow.orders, 1);
    assert.equal(narrow.revenueIdr, 50000);
    assert.equal(byProduct(sqlite, { from: '2026-12-02T00:00:00.000Z' }).length, 1);
  } finally {
    cleanup();
  }
});
