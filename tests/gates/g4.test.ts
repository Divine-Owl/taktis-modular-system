import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { installModule, installedModules, missingRequirements } from '@/core/install/install';
import { activeBom, saveBom } from '@/modules/production/bom';
import { batchMaterials, createBatch, getBatch } from '@/modules/production/batches';
import { completeBatch } from '@/modules/production/complete';
import { manifest as productionManifest } from '@/modules/production/manifest';
import { startBatch } from '@/modules/production/start';
import { stageLogs } from '@/modules/production/stages';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { getLevel, postMovement } from '@/modules/warehouse/ledger';
import { createLocationPort } from '@/modules/warehouse/ports/location';
import { createStockPort } from '@/modules/warehouse/ports/stock';
import { createTestDb } from '../helpers/db';

const ROOT = join(import.meta.dirname, '../..');
const CORE_DIR = join(ROOT, 'drizzle/core');
const WH_DIR = join(ROOT, 'drizzle/warehouse');
const PROD_DIR = join(ROOT, 'drizzle/production');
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
        sourceType: 'gate',
        sourceId: 'g',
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

test('Production cannot install without Warehouse', () => {
  const { sqlite, cleanup } = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
  try {
    assert.deepEqual(missingRequirements(productionManifest, []), ['warehouse']);
    const blocked = installModule(sqlite, { manifest: productionManifest, dir: PROD_DIR, licenseId: 'lic-g4', now: TS });
    assert.equal(blocked.ok, false);
    assert.match(blocked.error ?? '', /warehouse/);
    assert.deepEqual(installedModules(sqlite), []);
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    assert.equal(tables.includes('prod_batches'), false);
  } finally {
    cleanup();
  }
});

test('double completion consumes and receives exactly once', async () => {
  const { sqlite, kayu, kursi, batch, ports, cleanup } = fixture();
  try {
    const started = await startBatch(sqlite, ports, { batchId: batch.id, actorUserId: 'owner-1' }, TS);
    assert.equal(started.ok, true, started.ok ? '' : started.message);

    const first = completeBatch(sqlite, ports, { batchId: batch.id, actualQty: 9, actorUserId: 'owner-1' }, TS);
    const second = completeBatch(
      sqlite,
      ports,
      { batchId: batch.id, actualQty: 100, actorUserId: 'staff-1' },
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;

    assert.equal(second.data.alreadyCompleted, true);
    assert.equal(second.data.actualQty, 9);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kursi.id)?.on_hand, 9);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kayu.id)?.on_hand, 58);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, kayu.id)?.reserved, 0);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number }).n, 3);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'production.batch.completed'").get() as { n: number }).n,
      1,
    );
  } finally {
    cleanup();
  }
});

test('a partial material reservation rolls back and leaves the batch queued', async () => {
  const { sqlite, batch, ports, cleanup } = fixture();
  try {
    const partial = {
      ...ports,
      stock: {
        ...ports.stock,
        reserve: (_input: unknown, tx: { sqlite: typeof sqlite }) => {
          tx.sqlite
            .prepare(
              `INSERT INTO prod_stage_logs (id, batch_id, from_stage, to_stage, actor_user_id, note, created_at)
               VALUES ('partial', ?, 'queued', 'in_progress', 'owner-1', 'partial', ?)`,
            )
            .run(batch.id, TS.toISOString());
          return { ok: false as const, reason: 'conflict' as const, message: 'insufficient stock for M-1' };
        },
      },
    };

    const result = await startBatch(sqlite, partial, { batchId: batch.id, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message ?? '', /insufficient stock/);

    assert.equal(getBatch(sqlite, batch.id)?.stage, 'queued');
    assert.equal(getBatch(sqlite, batch.id)?.reservation_id, null);
    assert.equal(stageLogs(sqlite, batch.id).length, 0);
    assert.equal(batchMaterials(sqlite, batch.id)[0].reserved_qty, 0);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('a product keeps exactly one active BOM and no duplicate component', () => {
  const { sqlite, kursi, kayu, cleanup } = fixture();
  try {
    const current = activeBom(sqlite, kursi.id);
    assert.ok(current);
    const next = saveBom(sqlite, { productId: kursi.id, lines: [{ componentProductId: kayu.id, qty: 6 }] }, TS);
    assert.equal(next.ok, true);
    if (!next.ok) return;
    assert.equal(activeBom(sqlite, kursi.id)?.id, next.data.bomId);
    assert.notEqual(next.data.bomId, current.id);
    const actives = sqlite.prepare('SELECT COUNT(*) AS n FROM prod_boms WHERE product_id = ? AND active = 1').get(kursi.id) as {
      n: number;
    };
    assert.equal(actives.n, 1);

    assert.throws(
      () =>
        sqlite
          .prepare('INSERT INTO prod_boms (id, product_id, active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)')
          .run('dup', kursi.id, TS.toISOString(), TS.toISOString()),
      /UNIQUE/,
    );
    assert.throws(
      () =>
        sqlite
          .prepare(
            'INSERT INTO prod_bom_lines (id, bom_id, component_product_id, qty, scrap_bp, unit) VALUES (?, ?, ?, 1, 0, ?)',
          )
          .run('dup-line', next.data.bomId, kayu.id, 'pcs'),
      /UNIQUE/,
    );
  } finally {
    cleanup();
  }
});
