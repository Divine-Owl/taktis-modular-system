import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { createTestDb, tempDir } from './db';
import { insertBusiness, isoNow, uuid } from './fixtures';

function tableNames(sqlite: Database.Database): string[] {
  return (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
    name: string;
  }>).map((r) => r.name);
}

test('migrations apply from zero', () => {
  const db = createTestDb();
  try {
    assert.equal(tableNames(db.sqlite).includes('test_businesses'), true);
    const version = db.sqlite.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number };
    assert.equal(version.n, 1);
  } finally {
    db.cleanup();
  }
});

test('two databases created at the same time use different files', () => {
  const a = createTestDb();
  const b = createTestDb();
  try {
    assert.notEqual(a.file, b.file);
    insertBusiness(a.sqlite, 'fixed-id');
    const countInB = b.sqlite.prepare('SELECT COUNT(*) AS n FROM test_businesses').get() as { n: number };
    assert.equal(countInB.n, 0);
  } finally {
    a.cleanup();
    b.cleanup();
  }
});

test('each test file gets its own directory, and two directories are distinct', () => {
  const first = tempDir();
  const second = tempDir();
  assert.notEqual(first, second);
});

test('teardown deletes the database file and its WAL sidecars', () => {
  const db = createTestDb();
  insertBusiness(db.sqlite, uuid());
  const dir = db.dir;
  assert.equal(existsSync(db.file), true);
  db.cleanup();
  assert.equal(existsSync(dir), false);
  assert.equal(existsSync(`${db.file}-wal`), false);
  assert.equal(existsSync(`${db.file}-shm`), false);
});

test('fixtures produce ISO-8601 timestamps with milliseconds', () => {
  assert.match(isoNow(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});
