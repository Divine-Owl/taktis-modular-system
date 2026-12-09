import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createParty } from '@/core/parties/parties';
import { getShipment, saveShipment } from '@/modules/sales/shipments';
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
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  let seq = 0;
  const order = (status = 'paid'): string => {
    const id = `o-${seq++}`;
    handle.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 50000, 50000, 0, 'owner-1', ?, ?)`,
      )
      .run(id, `SO-${String(seq).padStart(4, '0')}`, party.id, status, TS.toISOString(), TS.toISOString());
    return id;
  };
  return { ...handle, party, order };
}

test('a tracking number saves and reads back', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order();
    const saved = saveShipment(sqlite, { orderId: id, courier: 'JNE', trackingNumber: 'JNE123456' }, TS);
    assert.equal(saved.ok, true, saved.ok ? '' : saved.message);
    if (!saved.ok) return;
    assert.equal(saved.data.courier, 'JNE');
    assert.equal(saved.data.tracking_number, 'JNE123456');
    assert.equal(saved.data.shipped_at, TS.toISOString());

    const read = getShipment(sqlite, id);
    assert.deepEqual(read, saved.data);
  } finally {
    cleanup();
  }
});

test('a second save corrects the pair and keeps the first shipped time', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order();
    saveShipment(sqlite, { orderId: id, courier: 'JNE', trackingNumber: 'JNE123456' }, TS);
    const later = new Date('2026-12-11T00:00:00.000Z');
    const corrected = saveShipment(sqlite, { orderId: id, courier: 'SiCepat', trackingNumber: 'SC999' }, later);
    assert.equal(corrected.ok, true, corrected.ok ? '' : corrected.message);
    if (!corrected.ok) return;
    assert.equal(corrected.data.courier, 'SiCepat');
    assert.equal(corrected.data.tracking_number, 'SC999');
    assert.equal(corrected.data.shipped_at, TS.toISOString());
    assert.equal(corrected.data.updated_at, later.toISOString());
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_shipments').get() as { n: number }).n, 1);
  } finally {
    cleanup();
  }
});

test('an edit after fulfilment is rejected and the stored row stands', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order('paid');
    saveShipment(sqlite, { orderId: id, courier: 'JNE', trackingNumber: 'JNE123456' }, TS);
    sqlite.prepare("UPDATE sales_orders SET status = 'fulfilled' WHERE id = ?").run(id);

    const rejected = saveShipment(sqlite, { orderId: id, courier: 'JNE', trackingNumber: 'JNE999' }, TS);
    assert.equal(rejected.ok, false);
    if (!rejected.ok) {
      assert.equal(rejected.reason, 'conflict');
      assert.match(rejected.message ?? '', /fulfilled/);
    }
    assert.equal(getShipment(sqlite, id)?.tracking_number, 'JNE123456');
  } finally {
    cleanup();
  }
});

test('cancelled orders, blank fields, and unknown orders are refused', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    assert.equal(saveShipment(sqlite, { orderId: 'nope', courier: 'JNE', trackingNumber: 'X' }, TS).ok, false);
    assert.equal(saveShipment(sqlite, { orderId: order(), courier: '  ', trackingNumber: 'X' }, TS).ok, false);
    assert.equal(saveShipment(sqlite, { orderId: order(), courier: 'JNE', trackingNumber: ' ' }, TS).ok, false);
    assert.equal(saveShipment(sqlite, { orderId: order('cancelled'), courier: 'JNE', trackingNumber: 'X' }, TS).ok, false);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_shipments').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('Chatbot can read the tracking number through the shipment row', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order();
    saveShipment(sqlite, { orderId: id, courier: 'JNE', trackingNumber: 'JNE123456' }, TS);
    const read = sqlite
      .prepare(
        `SELECT s.courier, s.tracking_number, o.number
         FROM sales_shipments s JOIN sales_orders o ON o.id = s.order_id
         WHERE o.id = ?`,
      )
      .get(id) as { courier: string; tracking_number: string; number: string };
    assert.deepEqual(read, { courier: 'JNE', tracking_number: 'JNE123456', number: 'SO-0001' });
  } finally {
    cleanup();
  }
});

test('no courier API call exists in the sales shipment code', () => {
  const source = readFileSync(join(import.meta.dirname, '../../src/modules/sales/shipments.ts'), 'utf8');
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /https?:\/\//);
  assert.doesNotMatch(source, /axios|got\(/);
});
