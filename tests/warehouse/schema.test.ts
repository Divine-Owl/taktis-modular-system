import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { runMigrations } from '@/core/db/migrate';
import {
  DEFAULT_LOCATION_ID,
  DEFAULT_LOCATION_NAME,
  createLocation,
  defaultLocation,
  listLocations,
} from '@/modules/warehouse/locations';
import { createLocationPort } from '@/modules/warehouse/ports/location';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const TS = new Date('2026-12-10T00:00:00.000Z');

function coreDb() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

function installWarehouse(sqlite: ReturnType<typeof coreDb>['sqlite']) {
  return runMigrations(sqlite, { roots: [{ module: 'warehouse', dir: WH_DIR }] });
}

test('install creates exactly one default location and a zero level per active product', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    const active = createProduct(sqlite, { sku: 'K-1', name: 'Kain', hppIdr: 1000 }, TS);
    createProduct(sqlite, { sku: 'K-2', name: 'Benang', hppIdr: 200 }, TS);
    installWarehouse(sqlite);

    const locations = listLocations(sqlite);
    assert.equal(locations.length, 1);
    assert.equal(locations[0].id, DEFAULT_LOCATION_ID);
    assert.equal(locations[0].name, DEFAULT_LOCATION_NAME);

    const levels = sqlite.prepare('SELECT * FROM wh_stock_levels ORDER BY product_id').all() as Array<{
      location_id: string;
      product_id: string;
      on_hand: number;
      reserved: number;
      min_stock: number;
    }>;
    assert.equal(levels.length, 2);
    assert.equal(levels.some((level) => level.product_id === active.id), true);
    assert.equal(levels.every((level) => level.on_hand === 0 && level.reserved === 0 && level.min_stock === 5), true);
  } finally {
    cleanup();
  }
});

test('the location port returns the default row and only active locations', async () => {
  const { sqlite, cleanup } = coreDb();
  try {
    installWarehouse(sqlite);
    const port = createLocationPort(sqlite);
    const def = await port.default();
    assert.equal(def.ok, true);
    if (def.ok) assert.deepEqual(def.data, { locationId: DEFAULT_LOCATION_ID, name: DEFAULT_LOCATION_NAME });

    sqlite.prepare("UPDATE wh_locations SET active = 0 WHERE id = 'loc-utama'").run();
    const missing = await port.default();
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.reason, 'unavailable');

    const empty = await port.list();
    assert.equal(empty.ok, true);
    if (empty.ok) assert.deepEqual(empty.data, []);

    sqlite.prepare("UPDATE wh_locations SET active = 1 WHERE id = 'loc-utama'").run();
    const list = await port.list();
    assert.equal(list.ok, true);
    if (list.ok) assert.deepEqual(list.data, [{ locationId: DEFAULT_LOCATION_ID, name: DEFAULT_LOCATION_NAME, active: true }]);
  } finally {
    cleanup();
  }
});

test('every level row references a real location and product', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    installWarehouse(sqlite);
    const violations = sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM wh_stock_levels l
         LEFT JOIN wh_locations loc ON loc.id = l.location_id
         LEFT JOIN core_products p ON p.id = l.product_id
         WHERE loc.id IS NULL OR p.id IS NULL`,
      )
      .get() as { n: number };
    assert.equal(violations.n, 0);
    assert.equal(sqlite.pragma('foreign_keys', { simple: true }), 1);
  } finally {
    cleanup();
  }
});

test('deleting a product that has a level row is restricted', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    const product = createProduct(sqlite, { sku: 'K-3', name: 'Tali', hppIdr: 50 }, TS);
    installWarehouse(sqlite);
    assert.throws(() => sqlite.prepare('DELETE FROM core_products WHERE id = ?').run(product.id), /FOREIGN KEY/);
  } finally {
    cleanup();
  }
});

test('a second location is a row plus level rows, not a schema change', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    createProduct(sqlite, { sku: 'K-4', name: 'Kancing', hppIdr: 10 }, TS);
    installWarehouse(sqlite);
    const schemaBefore = sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'wh_stock_levels'").get() as {
      sql: string;
    };

    const second = createLocation(sqlite, { name: 'Gudang Cabang' }, TS);
    assert.equal(second.name, 'Gudang Cabang');
    assert.equal(listLocations(sqlite).length, 2);
    const levels = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_levels WHERE location_id = ?').get(second.id) as {
      n: number;
    };
    assert.equal(levels.n, 1);

    const schemaAfter = sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'wh_stock_levels'").get() as {
      sql: string;
    };
    assert.equal(schemaAfter.sql, schemaBefore.sql);
    assert.equal(defaultLocation(sqlite)?.id, DEFAULT_LOCATION_ID);
  } finally {
    cleanup();
  }
});
