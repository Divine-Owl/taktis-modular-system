import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { saveBom } from '@/modules/production/bom';
import { batchMaterials, createBatch, getBatch } from '@/modules/production/batches';
import { startBatch } from '@/modules/production/start';
import { stageLogs } from '@/modules/production/stages';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { postMovement } from '@/modules/warehouse/ledger';
import { createLocationPort } from '@/modules/warehouse/ports/location';
import { createStockPort } from '@/modules/warehouse/ports/stock';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const PROD_DIR = join(import.meta.dirname, '../../drizzle/production');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture(stock = 100) {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'warehouse', dir: WH_DIR },
      { module: 'production', dir: PROD_DIR },
    ],
  });
  const kursi = createProduct(handle.sqlite, { sku: 'F-1', name: 'Kursi', priceIdr: 300000, hppIdr: 200000 }, TS);
  const kayu = createProduct(handle.sqlite, { sku: 'M-1', name: 'Kayu', priceIdr: 50000, hppIdr: 40000 }, TS);
  saveBom(handle.sqlite, { productId: kursi.id, lines: [{ componentProductId: kayu.id, qty: 4, scrapBp: 500 }] }, TS);
  if (stock > 0) {
    withTx(handle.sqlite, (tx) =>
      postMovement(
        tx,
        {
          productId: kayu.id,
          locationId: DEFAULT_LOCATION_ID,
          delta: stock,
          reason: 'opening',
          sourceType: 'test',
          sourceId: 't',
          idempotencyKey: 'open',
          actorUserId: 'owner-1',
        },
        TS,
      ),
    );
  }
  const created = createBatch(handle.sqlite, { productId: kursi.id, targetQty: 10, actorUserId: 'owner-1' }, TS);
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error('batch fixture failed');
  const ports = { stock: createStockPort(handle.sqlite), location: createLocationPort(handle.sqlite) };
  return { ...handle, kursi, kayu, batch: created.data.batch, ports };
}

test('a start reserves every planned material and logs the move', async () => {
  const { sqlite, kayu, batch, ports, cleanup } = fixture();
  try {
    const result = await startBatch(sqlite, ports, { batchId: batch.id, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.stage, 'in_progress');
    assert.equal(result.data.locationId, DEFAULT_LOCATION_ID);
    assert.equal(result.data.alreadyStarted, false);
    assert.ok(result.data.reservationId);

    const row = getBatch(sqlite, batch.id);
    assert.equal(row?.stage, 'in_progress');
    assert.equal(row?.reservation_id, result.data.reservationId);
    assert.equal(row?.started_at, TS.toISOString());

    const material = batchMaterials(sqlite, batch.id)[0];
    assert.equal(material.planned_qty, 42);
    assert.equal(material.reserved_qty, 42);
    assert.equal(material.consumed_qty, 0);

    const level = sqlite.prepare('SELECT reserved FROM wh_stock_levels WHERE product_id = ?').get(kayu.id) as {
      reserved: number;
    };
    assert.equal(level.reserved, 42);
    assert.equal(stageLogs(sqlite, batch.id).length, 1);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'production.batch.started'").get() as { n: number }).n,
      1,
    );
  } finally {
    cleanup();
  }
});

test('insufficient stock aborts and leaves the batch queued', async () => {
  const { sqlite, batch, ports, cleanup } = fixture(10);
  try {
    const result = await startBatch(sqlite, ports, { batchId: batch.id, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'conflict');
      assert.match(result.message ?? '', /insufficient stock/);
    }
    const row = getBatch(sqlite, batch.id);
    assert.equal(row?.stage, 'queued');
    assert.equal(row?.reservation_id, null);
    assert.equal(batchMaterials(sqlite, batch.id)[0].reserved_qty, 0);
    assert.equal(stageLogs(sqlite, batch.id).length, 0);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('a start retry returns the stored result and reserves once', async () => {
  const { sqlite, kayu, batch, ports, cleanup } = fixture();
  try {
    const first = await startBatch(sqlite, ports, { batchId: batch.id, actorUserId: 'owner-1' }, TS);
    const second = await startBatch(sqlite, ports, { batchId: batch.id, actorUserId: 'staff-1' }, TS);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(second.data.alreadyStarted, true);
    assert.equal(second.data.reservationId, first.data.reservationId);
    assert.deepEqual(second.data, { ...first.data, alreadyStarted: true });

    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number }).n, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM prod_stage_logs').get() as { n: number }).n, 1);
    const level = sqlite.prepare('SELECT reserved FROM wh_stock_levels WHERE product_id = ?').get(kayu.id) as {
      reserved: number;
    };
    assert.equal(level.reserved, 42);
  } finally {
    cleanup();
  }
});

test('a cancelled batch cannot start and a bad location fails cleanly', async () => {
  const { sqlite, batch, ports, cleanup } = fixture();
  try {
    sqlite.prepare("UPDATE prod_batches SET stage = 'cancelled' WHERE id = ?").run(batch.id);
    const cancelled = await startBatch(sqlite, ports, { batchId: batch.id, actorUserId: 'owner-1' }, TS);
    assert.equal(cancelled.ok, false);
    if (!cancelled.ok) assert.match(cancelled.message ?? '', /cancelled/);

    const other = createBatch(sqlite, { productId: batch.product_id, targetQty: 1, actorUserId: 'owner-1' }, TS);
    assert.equal(other.ok, true);
    if (!other.ok) return;
    const badLocation = await startBatch(
      sqlite,
      ports,
      { batchId: other.data.batch.id, actorUserId: 'owner-1', locationId: 'loc-nope' },
      TS,
    );
    assert.equal(badLocation.ok, false);
    assert.equal(getBatch(sqlite, other.data.batch.id)?.stage, 'queued');
  } finally {
    cleanup();
  }
});
