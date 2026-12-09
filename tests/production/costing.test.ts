import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { setLicenseState } from '@/core/license/license';
import { saveBom } from '@/modules/production/bom';
import { createBatch, getBatch } from '@/modules/production/batches';
import { completeBatch } from '@/modules/production/complete';
import { batchCost, costColumnPresent } from '@/modules/production/costing';
import { startBatch } from '@/modules/production/start';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { postMovement } from '@/modules/warehouse/ledger';
import { createLocationPort } from '@/modules/warehouse/ports/location';
import { createStockPort } from '@/modules/warehouse/ports/stock';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const PROD_DIR = join(import.meta.dirname, '../../drizzle/production');
const TS = new Date('2026-12-10T00:00:00.000Z');

function license(addons: string[]): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-test',
      modules: ['production'],
      addons,
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

function fixture(addons: string[] = ['PR-06']) {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'warehouse', dir: WH_DIR },
      { module: 'production', dir: PROD_DIR },
    ],
    addons,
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
  const ports = { stock: createStockPort(handle.sqlite), location: createLocationPort(handle.sqlite) };
  return { ...handle, kursi, kayu, batch: created.data.batch, ports };
}

async function started(fixtureResult: ReturnType<typeof fixture>) {
  const result = await startBatch(
    fixtureResult.sqlite,
    fixtureResult.ports,
    { batchId: fixtureResult.batch.id, actorUserId: 'owner-1' },
    TS,
  );
  assert.equal(result.ok, true, result.ok ? '' : result.message);
}

test('off: no cost column, no service, and completion still works', async () => {
  license([]);
  const fixtureResult = fixture([]);
  const { sqlite, batch, ports, cleanup } = fixtureResult;
  try {
    assert.equal(costColumnPresent(sqlite), false);
    await started(fixtureResult);
    const result = completeBatch(sqlite, ports, { batchId: batch.id, actualQty: 9, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.costIdr, null);
    assert.equal(getBatch(sqlite, batch.id)?.stage, 'completed');

    const read = batchCost(sqlite, batch.id);
    assert.equal(read.ok, false);
    if (!read.ok) assert.equal(read.reason, 'unavailable');
  } finally {
    cleanup();
  }
});

test('on: completion stores consumed quantity times the component HPP', async () => {
  license(['PR-06']);
  const fixtureResult = fixture();
  const { sqlite, kayu, batch, cleanup } = fixtureResult;
  try {
    assert.equal(costColumnPresent(sqlite), true);
    await started(fixtureResult);
    const result = completeBatch(sqlite, ports(fixtureResult), { batchId: batch.id, actualQty: 9, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;

    // 42 planned and consumed units at the completion-time HPP of 40,000.
    assert.equal(result.data.costIdr, 42 * kayu.hpp_idr);
    assert.equal(result.data.costIdr, 1_680_000);
    assert.equal(getBatch(sqlite, batch.id)?.cost_idr, 1_680_000);
    assert.equal(getBatch(sqlite, batch.id)?.costed_at, TS.toISOString());

    const read = batchCost(sqlite, batch.id);
    assert.equal(read.ok, true, read.ok ? '' : read.message);
    if (!read.ok) return;
    assert.equal(read.data?.costIdr, 1_680_000);
    assert.equal(read.data?.lines.length, 1);
    assert.deepEqual(read.data?.lines[0], {
      componentProductId: kayu.id,
      qty: 42,
      hppIdr: kayu.hpp_idr,
      costIdr: 42 * kayu.hpp_idr,
    });
  } finally {
    cleanup();
  }
});

test('on: a later HPP change and a replay leave the stored cost alone', async () => {
  license(['PR-06']);
  const fixtureResult = fixture();
  const { sqlite, kayu, batch, cleanup } = fixtureResult;
  try {
    await started(fixtureResult);
    const first = completeBatch(sqlite, ports(fixtureResult), { batchId: batch.id, actualQty: 9, actorUserId: 'owner-1' }, TS);
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    if (!first.ok) return;

    sqlite.prepare('UPDATE core_products SET hpp_idr = 999999 WHERE id = ?').run(kayu.id);

    const replay = completeBatch(
      sqlite,
      ports(fixtureResult),
      { batchId: batch.id, actualQty: 3, actorUserId: 'staff-1' },
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(replay.ok, true);
    if (!replay.ok) return;
    assert.equal(replay.data.alreadyCompleted, true);
    assert.equal(replay.data.costIdr, first.data.costIdr);
    assert.equal(getBatch(sqlite, batch.id)?.cost_idr, 1_680_000);
    assert.equal(getBatch(sqlite, batch.id)?.costed_at, TS.toISOString());
  } finally {
    cleanup();
  }
});

function ports(fixtureResult: ReturnType<typeof fixture>) {
  return { stock: createStockPort(fixtureResult.sqlite) };
}
