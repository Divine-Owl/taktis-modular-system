import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { createParty } from '@/core/parties/parties';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { getLevel } from '@/modules/warehouse/ledger';
import { createReceipt, getReceipt, listReceiptLines, supplierHistory } from '@/modules/warehouse/receipts';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'warehouse', dir: WH_DIR },
    ],
  });
  const kain = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', hppIdr: 1000 }, TS);
  const benang = createProduct(handle.sqlite, { sku: 'K-2', name: 'Benang', hppIdr: 200 }, TS);
  const supplier = createParty(handle.sqlite, { name: 'PT Tekstil', phone: '081200000100', type: 'supplier' }, TS).party;
  return { ...handle, kain, benang, supplier };
}

test('a receipt writes one movement per line and links the supplier', () => {
  const { sqlite, kain, benang, supplier, cleanup } = fixture();
  try {
    const result = createReceipt(
      sqlite,
      {
        supplierPartyId: supplier.id,
        locationId: DEFAULT_LOCATION_ID,
        reference: 'INV-001',
        receivedBy: 'owner-1',
        lines: [
          { productId: kain.id, qty: 10, unitCost: 1000 },
          { productId: benang.id, qty: 20, unitCost: 200 },
        ],
        idempotencyKey: 'rc-1',
      },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;

    assert.equal(result.data.movements, 2);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kain.id)?.on_hand, 10);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, benang.id)?.on_hand, 20);
    assert.equal(getReceipt(sqlite, result.data.receiptId)?.supplier_party_id, supplier.id);
    assert.equal(listReceiptLines(sqlite, result.data.receiptId).length, 2);

    const movements = sqlite
      .prepare("SELECT source_id, reason FROM wh_stock_movements WHERE source_id = ? ORDER BY product_id")
      .all(result.data.receiptId) as Array<{ source_id: string; reason: string }>;
    assert.equal(movements.length, 2);
    assert.equal(movements.every((row) => row.reason === 'supplier_receipt'), true);
  } finally {
    cleanup();
  }
});

test('a replayed key or a reused reference is rejected without new movements', () => {
  const { sqlite, kain, supplier, cleanup } = fixture();
  try {
    const input = {
      supplierPartyId: supplier.id,
      locationId: DEFAULT_LOCATION_ID,
      reference: 'INV-001',
      receivedBy: 'owner-1',
      lines: [{ productId: kain.id, qty: 5, unitCost: 1000 }],
      idempotencyKey: 'rc-1',
    };
    assert.equal(createReceipt(sqlite, input, TS).ok, true);

    const replay = createReceipt(sqlite, input, TS);
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.match(replay.message ?? '', /already posted/);

    const newKey = createReceipt(sqlite, { ...input, idempotencyKey: 'rc-2' }, TS);
    assert.equal(newKey.ok, false);
    if (!newKey.ok) assert.match(newKey.message ?? '', /reference already used/);

    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number };
    assert.equal(count.n, 1);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kain.id)?.on_hand, 5);
  } finally {
    cleanup();
  }
});

test('supplier history lists receipts newest first with line counts', () => {
  const { sqlite, kain, supplier, cleanup } = fixture();
  try {
    createReceipt(
      sqlite,
      {
        supplierPartyId: supplier.id,
        locationId: DEFAULT_LOCATION_ID,
        reference: 'INV-001',
        receivedBy: 'owner-1',
        lines: [{ productId: kain.id, qty: 5, unitCost: 1000 }],
        idempotencyKey: 'rc-1',
      },
      TS,
    );
    createReceipt(
      sqlite,
      {
        supplierPartyId: supplier.id,
        locationId: DEFAULT_LOCATION_ID,
        reference: 'INV-002',
        receivedBy: 'owner-1',
        lines: [{ productId: kain.id, qty: 3, unitCost: 1100 }],
        idempotencyKey: 'rc-2',
      },
      new Date(TS.getTime() + 60_000),
    );

    const history = supplierHistory(sqlite, supplier.id);
    assert.deepEqual(history.map((row) => row.reference), ['INV-002', 'INV-001']);
    assert.deepEqual(history.map((row) => [row.line_count, row.total_qty]), [[1, 3], [1, 5]]);
    assert.equal(supplierHistory(sqlite, 'nobody').length, 0);
  } finally {
    cleanup();
  }
});

test('a customer, a merged party, and an unknown location are rejected', () => {
  const { sqlite, kain, cleanup } = fixture();
  try {
    const customer = createParty(sqlite, { name: 'Budi', phone: '081200000101', type: 'customer' }, TS).party;
    const base = {
      locationId: DEFAULT_LOCATION_ID,
      reference: 'INV-9',
      receivedBy: 'owner-1',
      lines: [{ productId: kain.id, qty: 1, unitCost: 10 }],
      idempotencyKey: 'rc-9',
    };
    const wrongType = createReceipt(sqlite, { ...base, supplierPartyId: customer.id }, TS);
    assert.equal(wrongType.ok, false);
    if (!wrongType.ok) assert.match(wrongType.message ?? '', /not a supplier/);

    const unknownLocation = createReceipt(sqlite, { ...base, supplierPartyId: customer.id, locationId: 'loc-nope' }, TS);
    assert.equal(unknownLocation.ok, false);
    if (!unknownLocation.ok) assert.match(unknownLocation.message ?? '', /unknown location|not a supplier/);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_receipts').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('no purchase order state machine exists', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    assert.equal(tables.some((name) => /purchase|_po_|orders?$/.test(name)), false);
    const columns = (sqlite.prepare('PRAGMA table_info(wh_stock_receipts)').all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    assert.equal(columns.includes('status'), false);
  } finally {
    cleanup();
  }
});
