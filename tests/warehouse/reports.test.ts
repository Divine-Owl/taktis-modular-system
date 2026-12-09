import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { parseCsv } from '@/core/csv/csv';
import { withTx } from '@/core/db/tx';
import { DEFAULT_LOCATION_ID, createLocation } from '@/modules/warehouse/locations';
import { postMovement } from '@/modules/warehouse/ledger';
import {
  VALUATION_CSV_HEADER,
  movementHistory,
  stockValuation,
  totalValue,
  valuationCsv,
} from '@/modules/warehouse/reports';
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
  const benang = createProduct(handle.sqlite, { sku: 'K-2', name: 'Benang', hppIdr: 250 }, TS);
  const second = createLocation(handle.sqlite, { name: 'Gudang Cabang' }, TS);
  let seq = 0;
  const move = (productId: string, locationId: string, delta: number, at = TS) =>
    withTx(handle.sqlite, (tx) =>
      postMovement(
        tx,
        {
          productId,
          locationId,
          delta,
          reason: delta > 0 ? 'receive' : 'adjustment',
          sourceType: 'test',
          sourceId: 't',
          idempotencyKey: `mv-${seq++}`,
          actorUserId: 'owner-1',
        },
        at,
      ),
    );
  return { ...handle, kain, benang, second, move };
}

test('stock value is on hand times HPP per location', () => {
  const { sqlite, kain, benang, second, move, cleanup } = fixture();
  try {
    move(kain.id, DEFAULT_LOCATION_ID, 10);
    move(kain.id, second.id, 4);
    move(benang.id, DEFAULT_LOCATION_ID, 8);

    const rows = stockValuation(sqlite);
    assert.deepEqual(
      rows.map((row) => [row.sku, row.location_name, row.on_hand, row.hpp_idr, row.value_idr]),
      [
        ['K-2', 'Gudang Cabang', 0, 250, 0],
        ['K-1', 'Gudang Cabang', 4, 1000, 4000],
        ['K-2', 'Gudang Utama', 8, 250, 2000],
        ['K-1', 'Gudang Utama', 10, 1000, 10000],
      ],
    );
    assert.equal(totalValue(rows), 16000);

    const filtered = stockValuation(sqlite, second.id);
    assert.equal(filtered.length, 2);
    assert.equal(totalValue(filtered), 4000);
  } finally {
    cleanup();
  }
});

test('movement history is ordered by time then id', () => {
  const { sqlite, kain, move, cleanup } = fixture();
  try {
    move(kain.id, DEFAULT_LOCATION_ID, 5, TS);
    move(kain.id, DEFAULT_LOCATION_ID, 3, TS);
    move(kain.id, DEFAULT_LOCATION_ID, -1, new Date(TS.getTime() + 1000));

    const history = movementHistory(sqlite, kain.id);
    assert.equal(history.length, 3);
    const sameTime = history.filter((row) => row.created_at === TS.toISOString()).map((row) => row.id);
    assert.deepEqual(sameTime, [...sameTime].sort());
    assert.equal(history.at(-1)?.delta, -1);
    assert.equal(history.at(-1)?.reason, 'adjustment');
    assert.equal(history[0].sku, 'K-1');
    assert.equal(history[0].location_name, 'Gudang Utama');
  } finally {
    cleanup();
  }
});

test('the CSV export matches the table numeric columns byte for byte', () => {
  const { sqlite, kain, benang, move, cleanup } = fixture();
  try {
    move(kain.id, DEFAULT_LOCATION_ID, 10);
    move(benang.id, DEFAULT_LOCATION_ID, 8);

    const rows = stockValuation(sqlite);
    const csv = valuationCsv(rows);
    const parsed = parseCsv(csv);
    assert.deepEqual(parsed.header, [...VALUATION_CSV_HEADER]);
    assert.equal(parsed.rows.length, rows.length);
    assert.deepEqual(parsed.errors, []);

    parsed.rows.forEach((cells, index) => {
      assert.equal(Number(cells[3]), rows[index].on_hand);
      assert.equal(Number(cells[4]), rows[index].hpp_idr);
      assert.equal(Number(cells[5]), rows[index].value_idr);
      assert.equal(cells[3], String(rows[index].on_hand));
    });
  } finally {
    cleanup();
  }
});

test('a name with a comma stays one CSV field', () => {
  const { sqlite, cleanup, benang, move } = fixture();
  try {
    move(benang.id, DEFAULT_LOCATION_ID, 1);
    sqlite.prepare("UPDATE core_products SET name = 'Benang, Halus' WHERE id = ?").run(benang.id);
    const parsed = parseCsv(valuationCsv(stockValuation(sqlite)));
    assert.deepEqual(parsed.errors, []);
    const row = parsed.rows.find((cells) => cells[1] === 'K-2');
    assert.equal(row?.[2], 'Benang, Halus');
  } finally {
    cleanup();
  }
});

test('the report is flat rows with no time series or chart data', () => {
  const { sqlite, kain, move, cleanup } = fixture();
  try {
    move(kain.id, DEFAULT_LOCATION_ID, 2);
    const rows = stockValuation(sqlite);
    assert.equal(rows.every((row) => Number.isInteger(row.value_idr) && Number.isInteger(row.on_hand)), true);
    assert.equal(rows.every((row) => Object.keys(row).length === 8), true);
    const history = movementHistory(sqlite, kain.id);
    assert.equal(history.every((row) => typeof row.created_at === 'string'), true);
  } finally {
    cleanup();
  }
});
