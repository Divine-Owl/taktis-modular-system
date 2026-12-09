import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { saveBom } from '@/modules/production/bom';
import { batchMaterials, createBatch, getBatch } from '@/modules/production/batches';
import { completeBatch } from '@/modules/production/complete';
import { startBatch } from '@/modules/production/start';
import { stageLogs } from '@/modules/production/stages';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { getLevel, postMovement } from '@/modules/warehouse/ledger';
import { createLocationPort } from '@/modules/warehouse/ports/location';
import { createStockPort } from '@/modules/warehouse/ports/stock';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const PROD_DIR = join(import.meta.dirname, '../../drizzle/production');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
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
  withTx(handle.sqlite, (tx) =>
    postMovement(
      tx,
      {
        productId: kayu.id,
        locationId: DEFAULT_LOCATION_ID,
        delta: 100,
        reason: 'opening',
        sourceType: 'test',
        sourceId: 't',
        idempotencyKey: 'open',
        actorUserId: 'owner-1',
      },
      TS,
    ),
  );
  const created = createBatch(handle.sqlite, { productId: kursi.id, targetQty: 10, actorUserId: 'owner-1' }, TS);
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error('batch fixture failed');
  const stock = createStockPort(handle.sqlite);
  const ports = { stock, location: createLocationPort(handle.sqlite) };
  return { ...handle, kursi, kayu, batch: created.data.batch, ports };
}

async function started(fixtureResult: ReturnType<typeof fixture>) {
  const started = await startBatch(
    fixtureResult.sqlite,
    fixtureResult.ports,
    { batchId: fixtureResult.batch.id, actorUserId: 'owner-1' },
    TS,
  );
  assert.equal(started.ok, true, started.ok ? '' : started.message);
}

test('completion consumes materials and receives output once', async () => {
  const fixtureResult = fixture();
  const { sqlite, kursi, kayu, batch, ports, cleanup } = fixtureResult;
  try {
    await started(fixtureResult);
    const result = completeBatch(sqlite, ports, { batchId: batch.id, actualQty: 9, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.stage, 'completed');
    assert.equal(result.data.actualQty, 9);
    assert.equal(result.data.alreadyCompleted, false);

    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kayu.id)?.on_hand, 58);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kayu.id)?.reserved, 0);
    const output = getLevel(sqlite, DEFAULT_LOCATION_ID, kursi.id);
    assert.equal(output?.on_hand, 9);
    assert.equal(output?.reserved, 0);

    const material = batchMaterials(sqlite, batch.id)[0];
    assert.equal(material.consumed_qty, 42);
    assert.equal(material.reserved_qty, 42);

    const row = getBatch(sqlite, batch.id);
    assert.equal(row?.stage, 'completed');
    assert.equal(row?.actual_qty, 9);
    assert.equal(row?.completed_at, TS.toISOString());
    assert.deepEqual(
      stageLogs(sqlite, batch.id).map((log) => log.to_stage),
      ['in_progress', 'completed'],
    );
  } finally {
    cleanup();
  }
});

test('a second completion returns the stored result and moves no stock', async () => {
  const fixtureResult = fixture();
  const { sqlite, kursi, kayu, batch, ports, cleanup } = fixtureResult;
  try {
    await started(fixtureResult);
    const first = completeBatch(sqlite, ports, { batchId: batch.id, actualQty: 8, actorUserId: 'owner-1' }, TS);
    const second = completeBatch(
      sqlite,
      ports,
      { batchId: batch.id, actualQty: 3, actorUserId: 'staff-1' },
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(second.data.alreadyCompleted, true);
    assert.equal(second.data.actualQty, 8);
    assert.equal(second.data.completedAt, first.data.completedAt);

    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kursi.id)?.on_hand, 8);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kayu.id)?.on_hand, 58);
    assert.equal(stageLogs(sqlite, batch.id).length, 2);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'production.batch.completed'").get() as { n: number }).n,
      1,
    );
  } finally {
    cleanup();
  }
});

test('a queued or cancelled batch cannot complete and output must be positive', async () => {
  const fixtureResult = fixture();
  const { sqlite, batch, ports, cleanup } = fixtureResult;
  try {
    const queued = completeBatch(sqlite, ports, { batchId: batch.id, actualQty: 5, actorUserId: 'owner-1' }, TS);
    assert.equal(queued.ok, false);
    if (!queued.ok) assert.match(queued.message ?? '', /start the batch/);

    await started(fixtureResult);
    for (const actualQty of [0, -1]) {
      const result = completeBatch(sqlite, ports, { batchId: batch.id, actualQty, actorUserId: 'owner-1' }, TS);
      assert.equal(result.ok, false, String(actualQty));
    }
    assert.equal(getBatch(sqlite, batch.id)?.stage, 'in_progress');
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, batch.product_id), null);
  } finally {
    cleanup();
  }
});

test('completion rolls back both stock moves when receive fails', async () => {
  const fixtureResult = fixture();
  const { sqlite, kursi, kayu, batch, ports, cleanup } = fixtureResult;
  try {
    await started(fixtureResult);
    const failing = {
      ...ports,
      stock: {
        ...ports.stock,
        receive: () => ({ ok: false as const, reason: 'unavailable' as const, message: 'warehouse offline' }),
      },
    };
    const result = completeBatch(sqlite, failing, { batchId: batch.id, actualQty: 5, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'unavailable');

    assert.equal(getBatch(sqlite, batch.id)?.stage, 'in_progress');
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kayu.id)?.on_hand, 100);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kayu.id)?.reserved, 42);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kursi.id), null);
    assert.equal(stageLogs(sqlite, batch.id).length, 1);
  } finally {
    cleanup();
  }
});
