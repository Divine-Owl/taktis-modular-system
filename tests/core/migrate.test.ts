import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { getModuleVersions, getSchemaVersion, runMigrations } from '@/core/db/migrate';
import { copyFixtures, createTestDb } from '../helpers/db';

function tableNames(sqlite: Database.Database): string[] {
  return (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
    name: string;
  }>).map((r) => r.name);
}

test('applying migrations twice is a no-op', () => {
  const dir = copyFixtures();
  const sqlite = new Database(join(dir, 'twice.db'));
  const roots = [{ module: 'test', dir }];

  const first = runMigrations(sqlite, { roots, addons: ['TEST-ADDON'] });
  assert.deepEqual(first.applied, ['test/0001_core.sql', 'test/0002_addon.sql']);

  const second = runMigrations(sqlite, { roots, addons: ['TEST-ADDON'] });
  assert.deepEqual(second.applied, []);
  assert.equal(getSchemaVersion(sqlite), 2);
  sqlite.close();
});

test('a failing migration rolls back and leaves the version unchanged', () => {
  const dir = copyFixtures();
  const sqlite = new Database(join(dir, 'broken.db'));
  runMigrations(sqlite, { roots: [{ module: 'test', dir }], addons: ['TEST-ADDON'] });
  const before = getModuleVersions(sqlite);

  const brokenDir = join(dir, 'broken');
  mkdirSync(brokenDir, { recursive: true });
  writeFileSync(
    join(brokenDir, '0001_half.sql'),
    'CREATE TABLE half_written (id TEXT PRIMARY KEY);\nINSERT INTO missing_table VALUES (1);\n',
  );

  assert.throws(() => runMigrations(sqlite, { roots: [{ module: 'broken', dir: brokenDir }] }));

  assert.deepEqual(getModuleVersions(sqlite), before);
  assert.equal(tableNames(sqlite).includes('half_written'), false);
  sqlite.close();
});

test('an add-on migration applies only when the add-on is licensed', () => {
  const off = createTestDb();
  assert.equal(tableNames(off.sqlite).includes('test_addon_rows'), false);
  off.cleanup();

  const on = createTestDb({ addons: ['TEST-ADDON'] });
  assert.equal(tableNames(on.sqlite).includes('test_addon_rows'), true);
  on.cleanup();
});
