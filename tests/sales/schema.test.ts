import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { createParty } from '@/core/parties/parties';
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
  const product = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  handle.sqlite
    .prepare('INSERT INTO sales_channels (id, name, type, fee_percent_bp, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)')
    .run('ch-shopee', 'Shopee', 'marketplace', 800, TS.toISOString(), TS.toISOString());
  return { ...handle, product, party };
}

function order(overrides: Record<string, unknown> = {}) {
  return {
    id: 'o-1',
    number: 'INV-0001',
    party_id: '',
    status: 'draft',
    subtotal_idr: 100000,
    discount_idr: 5000,
    fee_idr: 7600,
    hpp_idr: 60000,
    total_idr: 95000,
    net_profit_idr: 27400,
    created_by: 'owner-1',
    created_at: TS.toISOString(),
    updated_at: TS.toISOString(),
    ...overrides,
  };
}

function insertOrder(sqlite: ReturnType<typeof fixture>['sqlite'], row: ReturnType<typeof order>): void {
  sqlite
    .prepare(
      `INSERT INTO sales_orders
        (id, number, party_id, channel_id, status, subtotal_idr, discount_idr, fee_idr, hpp_idr, total_idr,
         net_profit_idr, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.number,
      row.party_id,
      'ch-shopee',
      row.status,
      row.subtotal_idr,
      row.discount_idr,
      row.fee_idr,
      row.hpp_idr,
      row.total_idr,
      row.net_profit_idr,
      row.created_by,
      row.created_at,
      row.updated_at,
    );
}

test('orders reference a Core party and a channel, and items reference a product', () => {
  const { sqlite, product, party, cleanup } = fixture();
  try {
    insertOrder(sqlite, order({ party_id: party.id }));
    sqlite
      .prepare(
        `INSERT INTO sales_order_items
          (id, order_id, product_id, sku_snapshot, name_snapshot, qty, unit_price_idr, unit_hpp_idr, discount_idr, line_total_idr)
         VALUES ('i-1', 'o-1', ?, 'K-1', 'Kain', 2, 50000, 30000, 5000, 95000)`,
      )
      .run(product.id);

    assert.throws(() => insertOrder(sqlite, order({ id: 'o-2', number: 'INV-0002', party_id: 'nobody' })), /FOREIGN KEY/);
    assert.throws(
      () => sqlite.prepare("UPDATE sales_orders SET channel_id = 'nope' WHERE id = 'o-1'").run(),
      /FOREIGN KEY/,
    );
    assert.throws(
      () => sqlite.prepare("UPDATE sales_order_items SET product_id = 'nope' WHERE id = 'i-1'").run(),
      /FOREIGN KEY/,
    );
    assert.equal(sqlite.pragma('foreign_keys', { simple: true }), 1);
  } finally {
    cleanup();
  }
});

test('money columns are integers and quantities are positive', () => {
  const { sqlite, party, product, cleanup } = fixture();
  try {
    insertOrder(sqlite, order({ party_id: party.id }));
    assert.throws(() => sqlite.prepare("UPDATE sales_orders SET subtotal_idr = -1 WHERE id = 'o-1'").run(), /CHECK/);
    assert.throws(
      () =>
        sqlite
          .prepare(
            `INSERT INTO sales_order_items
              (id, order_id, product_id, sku_snapshot, name_snapshot, qty, unit_price_idr, unit_hpp_idr, discount_idr, line_total_idr)
             VALUES ('i-1', 'o-1', ?, 'K-1', 'Kain', 0, 1, 1, 0, 0)`,
          )
          .run(product.id),
      /CHECK/,
    );
  } finally {
    cleanup();
  }
});

test('the order stores the channel fee as an amount, not only a percent', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    insertOrder(sqlite, order({ party_id: party.id, fee_idr: 7600 }));
    const row = sqlite.prepare('SELECT fee_idr, total_idr, status FROM sales_orders WHERE id = ?').get('o-1') as {
      fee_idr: number;
      total_idr: number;
      status: string;
    };
    assert.equal(row.fee_idr, 7600);
    assert.equal(Number.isInteger(row.fee_idr), true);
    assert.equal(row.status, 'draft');
  } finally {
    cleanup();
  }
});

test('the order number is unique', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    insertOrder(sqlite, order({ party_id: party.id }));
    assert.throws(() => insertOrder(sqlite, order({ id: 'o-2', party_id: party.id })), /UNIQUE/);
  } finally {
    cleanup();
  }
});

test('the status column only accepts the five states', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    insertOrder(sqlite, order({ party_id: party.id }));
    assert.throws(() => sqlite.prepare("UPDATE sales_orders SET status = 'returned' WHERE id = 'o-1'").run(), /CHECK/);
    for (const status of ['confirmed', 'paid', 'fulfilled', 'cancelled']) {
      sqlite.prepare('UPDATE sales_orders SET status = ? WHERE id = ?').run(status, 'o-1');
    }
  } finally {
    cleanup();
  }
});

test('payments and shipments reference the order and stay attached', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    insertOrder(sqlite, order({ party_id: party.id }));
    sqlite
      .prepare(
        `INSERT INTO sales_payments (id, order_id, method, amount_idr, paid_at, recorded_by, created_at)
         VALUES ('p-1', 'o-1', 'transfer', 50000, ?, 'owner-1', ?)`,
      )
      .run(TS.toISOString(), TS.toISOString());
    sqlite
      .prepare('INSERT INTO sales_shipments (id, order_id, courier, tracking_number, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('s-1', 'o-1', 'JNE', 'JNE123', TS.toISOString());

    assert.throws(
      () =>
        sqlite
          .prepare('INSERT INTO sales_shipments (id, order_id, courier, tracking_number, updated_at) VALUES (?, ?, ?, ?, ?)')
          .run('s-2', 'o-1', 'JNE', 'JNE999', TS.toISOString()),
      /UNIQUE/,
    );
    sqlite.prepare("DELETE FROM sales_orders WHERE id = 'o-1'").run();
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_payments').get() as { n: number }).n, 0);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_shipments').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});
