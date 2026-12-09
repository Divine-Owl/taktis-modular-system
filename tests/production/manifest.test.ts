import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { dashboardCards } from '@/core/dashboard/cards';
import { installModule, installedModules, missingRequirements } from '@/core/install/install';
import { visibleNav } from '@/core/settings/nav';
import { manifest as productionManifest, productionCardSummary } from '@/modules/production/manifest';
import { manifest as warehouseManifest } from '@/modules/warehouse/manifest';
import { createTestDb } from '../helpers/db';

const ROOT = join(import.meta.dirname, '../..');
const CORE_DIR = join(ROOT, 'drizzle/core');
const WH_DIR = join(ROOT, 'drizzle/warehouse');
const PROD_DIR = join(ROOT, 'drizzle/production');
const TS = new Date('2026-12-10T10:00:00.000Z');

function db() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

test('the manifest declares the Warehouse dependency, nav, card, events, and migrations', () => {
  assert.equal(productionManifest.id, 'production');
  assert.equal(productionManifest.schemaVersion, 3);
  assert.deepEqual(productionManifest.requires, [
    { id: 'core', range: '^0.1' },
    { id: 'warehouse', range: '^0.1' },
  ]);
  assert.deepEqual(productionManifest.permissions.map((entry) => entry.key), ['production.write']);
  assert.deepEqual(productionManifest.navItems.map((item) => [item.key, item.href]), [['production.batches', '/production']]);
  assert.equal(productionManifest.navItems[0].permission, 'production.write');
  assert.equal(productionManifest.dashboard?.label, 'Produksi');
  assert.deepEqual(productionManifest.jobs, []);
  assert.deepEqual(productionManifest.eventsProduced, [
    'production.batch.started',
    'production.stage.changed',
    'production.batch.completed',
  ]);
  assert.deepEqual(productionManifest.eventsConsumed, []);
  assert.deepEqual(productionManifest.portsProvided, []);
  assert.deepEqual(productionManifest.portsConsumed, ['CatalogPort', 'StockPort', 'NumberingPort', 'AuditPort']);
  assert.deepEqual(productionManifest.migrations, [
    { file: '0001_init.sql' },
    { file: '0002_start.sql' },
    { file: '0003_costing.sql' },
  ]);
});

test('installing Production without Warehouse is blocked with a clear message', () => {
  const { sqlite, cleanup } = db();
  try {
    assert.deepEqual(missingRequirements(productionManifest, []), ['warehouse']);
    assert.deepEqual(missingRequirements(productionManifest, ['warehouse']), []);

    const blocked = installModule(sqlite, {
      manifest: productionManifest,
      dir: PROD_DIR,
      licenseId: 'lic-prod',
      now: TS,
    });
    assert.equal(blocked.ok, false);
    assert.match(blocked.error ?? '', /production requires module\(s\) installed first: warehouse/);
    assert.deepEqual(blocked.applied, []);
    assert.deepEqual(installedModules(sqlite), []);
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    assert.equal(tables.includes('prod_batches'), false);
  } finally {
    cleanup();
  }
});

test('Warehouse installs first and then Production installs with both migrations', () => {
  const { sqlite, cleanup } = db();
  try {
    const first = installModule(sqlite, { manifest: warehouseManifest, dir: WH_DIR, licenseId: 'lic-wh', now: TS });
    assert.equal(first.ok, true, first.error);
    const second = installModule(sqlite, { manifest: productionManifest, dir: PROD_DIR, licenseId: 'lic-prod', now: TS });
    assert.equal(second.ok, true, second.error);
    assert.deepEqual(second.applied, ['production/0001_init.sql', 'production/0002_start.sql']);
    assert.deepEqual(installedModules(sqlite), ['production', 'warehouse']);
  } finally {
    cleanup();
  }
});

test('the nav entry and the card appear only when Production is installed', () => {
  const { sqlite, cleanup } = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'production', dir: PROD_DIR },
    ],
  });
  try {
    const kabinet = createProduct(sqlite, { sku: 'F-1', name: 'Kabinet', priceIdr: 900000, hppIdr: 600000 }, TS);
    const day = (offset: number): string =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    sqlite
      .prepare('INSERT INTO prod_boms (id, product_id, active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)')
      .run('bom-1', kabinet.id, TS.toISOString(), TS.toISOString());
    sqlite
      .prepare(
        `INSERT INTO prod_batches
          (id, code, product_id, bom_id, target_qty, stage, due_date, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'bom-1', 10, 'queued', ?, 'owner-1', ?, ?)`,
      )
      .run('late', 'B-0001', kabinet.id, day(-1), TS.toISOString(), TS.toISOString());
    sqlite
      .prepare(
        `INSERT INTO prod_batches
          (id, code, product_id, bom_id, target_qty, stage, due_date, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'bom-1', 5, 'in_progress', ?, 'owner-1', ?, ?)`,
      )
      .run('ontime', 'B-0002', kabinet.id, day(1), TS.toISOString(), TS.toISOString());

    const withWarehouse = dashboardCards([warehouseManifest, productionManifest], ['warehouse'], sqlite);
    assert.deepEqual(
      withWarehouse.map((card) => card.moduleId),
      ['warehouse'],
    );
    assert.equal(visibleNav(['warehouse'], 'owner').some((item) => item.href === '/production'), false);

    const both = dashboardCards([warehouseManifest, productionManifest], ['warehouse', 'production'], sqlite);
    assert.deepEqual(
      both.map((card) => card.moduleId),
      ['warehouse', 'production'],
    );
    const card = both[1];
    assert.equal(card.label, 'Produksi');
    assert.equal(card.href, '/production');
    assert.match(card.summary, /2 batch aktif/);
    assert.match(card.summary, /1 terlambat/);
    assert.match(productionCardSummary(sqlite), /2 batch aktif · 1 terlambat/);
    assert.equal(visibleNav(['warehouse', 'production'], 'owner').some((item) => item.href === '/production'), true);

    const staticCard = dashboardCards([productionManifest], ['production'])[0];
    assert.equal(staticCard.summary, productionManifest.dashboard?.summary);
  } finally {
    cleanup();
  }
});
