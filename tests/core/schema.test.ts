import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { BUSINESS_ID, CORE_TABLE_NAMES } from '@/core/db/schema/core';
import { runMigrations } from '@/core/db/migrate';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');

function tableNames(sqlite: Database.Database): string[] {
  return (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
      name: string;
    }>
  ).map((r) => r.name);
}

function coreDb(addons: string[] = []) {
  const db = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }], addons });
  return db;
}

function business(sqlite: Database.Database, id = BUSINESS_ID): void {
  sqlite
    .prepare('INSERT INTO core_businesses (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(id, 'Toko Uji', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
}

function party(sqlite: Database.Database, id: string, phone: string | null = null, mergedInto: string | null = null): void {
  sqlite
    .prepare(
      'INSERT INTO core_parties (id, type, name, phone, merged_into_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(id, 'customer', `Party ${id}`, phone, mergedInto, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
}

test('all 21 core tables exist after migration', () => {
  const db = coreDb();
  try {
    const names = tableNames(db.sqlite);
    for (const table of CORE_TABLE_NAMES) {
      assert.equal(names.includes(table), true, `missing table ${table}`);
    }
    assert.equal(CORE_TABLE_NAMES.length, 21);
  } finally {
    db.cleanup();
  }
});

test('add-on tables appear only when the add-on is licensed', () => {
  const off = coreDb();
  assert.equal(tableNames(off.sqlite).includes('core_ai_usage'), false);
  assert.equal(tableNames(off.sqlite).includes('core_export_runs'), false);
  off.cleanup();

  const on = coreDb(['CR-14', 'CR-20']);
  assert.equal(tableNames(on.sqlite).includes('core_ai_usage'), true);
  assert.equal(tableNames(on.sqlite).includes('core_export_runs'), true);
  on.cleanup();
});

test('sku is unique and barcode is unique only when present', () => {
  const db = coreDb();
  try {
    business(db.sqlite);
    const insert = db.sqlite.prepare(
      'INSERT INTO core_products (id, sku, name, barcode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const ts = '2026-12-10T00:00:00.000Z';
    insert.run('p1', 'SKU-1', 'Kain', null, ts, ts);
    insert.run('p2', 'SKU-2', 'Benang', null, ts, ts);
    assert.throws(() => insert.run('p3', 'SKU-1', 'Duplicate', null, ts, ts), /UNIQUE/);
    insert.run('p4', 'SKU-3', 'Barcode first', '899', ts, ts);
    assert.throws(() => insert.run('p5', 'SKU-4', 'Barcode dup', '899', ts, ts), /UNIQUE/);
    assert.throws(() => insert.run('p6', 'SKU-5', 'Barcode dup again', '899', ts, ts), /UNIQUE/);
  } finally {
    db.cleanup();
  }
});

test('settings are a single row', () => {
  const db = coreDb();
  try {
    business(db.sqlite);
    assert.throws(() => business(db.sqlite, 'second'), /CHECK/);
  } finally {
    db.cleanup();
  }
});

test('a party with a merge target cannot be deleted', () => {
  const db = coreDb();
  try {
    business(db.sqlite);
    party(db.sqlite, 'a');
    party(db.sqlite, 'b', null, 'a');
    assert.throws(() => db.sqlite.prepare('DELETE FROM core_parties WHERE id = ?').run('a'), /FOREIGN KEY/);
    db.sqlite.prepare('DELETE FROM core_parties WHERE id = ?').run('b');
    db.sqlite.prepare('DELETE FROM core_parties WHERE id = ?').run('a');
  } finally {
    db.cleanup();
  }
});

test('merged_into_id is a self reference', () => {
  const db = coreDb();
  try {
    business(db.sqlite);
    party(db.sqlite, 'a');
    assert.throws(() => party(db.sqlite, 'b', null, 'missing'), /FOREIGN KEY/);
  } finally {
    db.cleanup();
  }
});

test('duplicate phones are allowed and warn at the service layer', () => {
  const db = coreDb();
  try {
    business(db.sqlite);
    party(db.sqlite, 'a', '+6281200000001');
    party(db.sqlite, 'b', '+6281200000001');
    const count = db.sqlite.prepare('SELECT COUNT(*) AS n FROM core_parties').get() as { n: number };
    assert.equal(count.n, 2);
  } finally {
    db.cleanup();
  }
});

test('money column rejects a negative price', () => {
  const db = coreDb();
  try {
    business(db.sqlite);
    assert.throws(() =>
      db.sqlite
        .prepare('INSERT INTO core_products (id, sku, name, price_idr, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('p', 'SKU-N', 'Negative', -1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z'),
    );
  } finally {
    db.cleanup();
  }
});
