import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { importOpeningStock, listOpeningImports, scanBarcode } from '@/modules/warehouse/import';
import { getLevel, movementSum } from '@/modules/warehouse/ledger';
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
  const kain = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', hppIdr: 1000, barcode: '8991234567890' }, TS);
  const benang = createProduct(handle.sqlite, { sku: 'K-2', name: 'Benang', hppIdr: 200 }, TS);
  return { ...handle, kain, benang };
}

test('an unknown SKU is reported and skipped while valid rows commit', () => {
  const { sqlite, kain, benang, cleanup } = fixture();
  try {
    const result = importOpeningStock(
      sqlite,
      {
        csv: ['sku,quantity,location,note', 'K-1,12,,stok awal', 'NOPE,4,,', 'K-2,7,Gudang Utama,'].join('\n'),
        importedBy: 'owner-1',
      },
      TS,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.imported, 2);
    assert.deepEqual(result.data.skipped, [{ row: 3, message: 'unknown sku: NOPE' }]);

    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kain.id)?.on_hand, 12);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, benang.id)?.on_hand, 7);
    const note = sqlite.prepare('SELECT note FROM wh_stock_movements WHERE product_id = ?').get(kain.id) as {
      note: string | null;
    };
    assert.equal(note.note, 'stok awal');
    assert.equal(movementSum(sqlite, DEFAULT_LOCATION_ID, kain.id), 12);
    assert.equal(listOpeningImports(sqlite).length, 1);
  } finally {
    cleanup();
  }
});

test('the same file hash cannot import twice', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const csv = ['sku,quantity', 'K-1,5'].join('\n');
    const first = importOpeningStock(sqlite, { csv, importedBy: 'owner-1' }, TS);
    assert.equal(first.ok, true);
    const second = importOpeningStock(sqlite, { csv, importedBy: 'owner-2' }, TS);
    assert.equal(second.ok, false);
    if (!second.ok) {
      assert.equal(second.reason, 'conflict');
      assert.match(second.message ?? '', /already imported/);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number }).n, 1);
  } finally {
    cleanup();
  }
});

test('a quoted SKU and a UTF-8 BOM parse', () => {
  const { sqlite, kain, cleanup } = fixture();
  try {
    const csv = `\ufeffsku,quantity\n"K-1",3\n`;
    const result = importOpeningStock(sqlite, { csv, importedBy: 'owner-1' }, TS);
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (result.ok) assert.equal(result.data.imported, 1);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kain.id)?.on_hand, 3);
  } finally {
    cleanup();
  }
});

test('a row with a bad quantity is skipped and nothing else is lost', () => {
  const { sqlite, kain, cleanup } = fixture();
  try {
    const result = importOpeningStock(
      sqlite,
      { csv: ['sku,quantity', 'K-1,0', 'K-2,abc'].join('\n'), importedBy: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.message ?? '', /row 2: quantity must be a positive integer/);
      assert.match(result.message ?? '', /row 3: quantity must be a positive integer/);
    }
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kain.id), null);
    assert.equal(listOpeningImports(sqlite).length, 0);
  } finally {
    cleanup();
  }
});

test('scan input resolves an exact barcode and rejects a near miss', () => {
  const { sqlite, kain, cleanup } = fixture();
  try {
    assert.equal(scanBarcode(sqlite, '8991234567890')?.id, kain.id);
    assert.equal(scanBarcode(sqlite, ' 8991234567890 ')?.id, kain.id);
    assert.equal(scanBarcode(sqlite, '899123456789'), null);
    assert.equal(scanBarcode(sqlite, ''), null);
  } finally {
    cleanup();
  }
});
