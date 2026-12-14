import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct, findProductBySku } from '@/core/catalog/catalog';
import { createParty } from '@/core/parties/parties';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-14T00:00:00.000Z');

function coreDb() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

test('core_supplier_prefixes table exists and enforces party_id foreign key', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'core_supplier_prefixes'")
      .all() as Array<{ name: string }>;
    assert.equal(tables.length, 1);

    const supplier = createParty(sqlite, { name: 'PT Maju Terus', type: 'supplier' }, TS).party;
    sqlite
      .prepare('INSERT INTO core_supplier_prefixes (prefix, party_id, created_by, created_at) VALUES (?, ?, ?, ?)')
      .run('MTA-', supplier.id, 'staff-1', TS.toISOString());

    const row = sqlite.prepare('SELECT * FROM core_supplier_prefixes WHERE prefix = ?').get('MTA-') as {
      prefix: string;
      party_id: string;
      created_by: string | null;
      created_at: string;
    };
    assert.equal(row.party_id, supplier.id);
    assert.equal(row.created_by, 'staff-1');

    assert.throws(
      () =>
        sqlite
          .prepare('INSERT INTO core_supplier_prefixes (prefix, party_id, created_by, created_at) VALUES (?, ?, ?, ?)')
          .run('BAD-', 'nonexistent-party', 'staff-1', TS.toISOString()),
      /FOREIGN KEY/,
    );
  } finally {
    cleanup();
  }
});

test('core_products accepts min_qty, pack_label, units_per_pack with defaults and constraints', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    const defaults = createProduct(sqlite, { sku: 'DEF-01', name: 'Default Item' }, TS);
    assert.equal(defaults.min_qty, 0);
    assert.equal(defaults.pack_label, null);
    assert.equal(defaults.units_per_pack, 1);

    const packed = createProduct(
      sqlite,
      {
        sku: 'PCK-01',
        name: 'Packed Item',
        minQty: 12,
        packLabel: 'dus',
        unitsPerPack: 24,
      },
      TS,
    );
    assert.equal(packed.min_qty, 12);
    assert.equal(packed.pack_label, 'dus');
    assert.equal(packed.units_per_pack, 24);

    assert.throws(() =>
      createProduct(sqlite, { sku: 'BAD-MIN', name: 'Bad Min', minQty: -1 }, TS),
    );
    assert.throws(() =>
      createProduct(sqlite, { sku: 'BAD-PACK', name: 'Bad Pack', unitsPerPack: 0 }, TS),
    );
  } finally {
    cleanup();
  }
});

test('core_products enforces case-insensitive SKU uniqueness', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    const created = createProduct(sqlite, { sku: 'MTA-001', name: 'Baut Baja' }, TS);
    assert.equal(findProductBySku(sqlite, 'mta-001')?.id, created.id);

    assert.throws(
      () =>
        sqlite
          .prepare('INSERT INTO core_products (id, sku, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
          .run('p-dup-sql', 'mta-001', 'Duplicate Lower', TS.toISOString(), TS.toISOString()),
      /UNIQUE/,
    );

    assert.throws(
      () => createProduct(sqlite, { sku: 'mta-001', name: 'Duplicate Helper' }, TS),
      /UNIQUE/,
    );
  } finally {
    cleanup();
  }
});
