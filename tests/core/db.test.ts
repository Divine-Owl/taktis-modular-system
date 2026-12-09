import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { openDatabase } from '@/core/db/client';
import { isInTransaction, withTx } from '@/core/db/tx';
import { tempDir } from '../helpers/db';

function fixture() {
  const dir = tempDir('taktis-tx-');
  const file = join(dir, 'db.sqlite');
  const sqlite = openDatabase(file);
  sqlite.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT UNIQUE)');
  return { dir, file, sqlite };
}

test('pragmas are set on open', () => {
  const { sqlite, dir } = fixture();
  try {
    assert.equal(sqlite.pragma('journal_mode', { simple: true }), 'wal');
    assert.equal(sqlite.pragma('foreign_keys', { simple: true }), 1);
    assert.equal(sqlite.pragma('busy_timeout', { simple: true }), 5000);
    assert.equal(sqlite.pragma('synchronous', { simple: true }), 1);
  } finally {
    sqlite.close();
  }
});

test('nested withTx calls share the outer transaction', () => {
  const { sqlite } = fixture();
  try {
    withTx(sqlite, (outer) => {
      assert.equal(outer.depth, 0);
      sqlite.prepare('INSERT INTO t (v) VALUES (?)').run('a');
      withTx(sqlite, (inner) => {
        assert.equal(inner.id, outer.id);
        assert.equal(inner.depth, 1);
        sqlite.prepare('INSERT INTO t (v) VALUES (?)').run('b');
      });
      assert.equal(isInTransaction(sqlite), true);
    });
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number };
    assert.equal(count.n, 2);
    assert.equal(isInTransaction(sqlite), false);
  } finally {
    sqlite.close();
  }
});

test('a thrown error rolls back every write at every depth', () => {
  const { sqlite } = fixture();
  try {
    assert.throws(() =>
      withTx(sqlite, () => {
        sqlite.prepare('INSERT INTO t (v) VALUES (?)').run('outer');
        withTx(sqlite, () => {
          sqlite.prepare('INSERT INTO t (v) VALUES (?)').run('inner');
          throw new Error('boom');
        });
      }),
    );
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number };
    assert.equal(count.n, 0);
  } finally {
    sqlite.close();
  }
});

test('a duplicate key rolls back only after the constraint fires', () => {
  const { sqlite } = fixture();
  try {
    sqlite.prepare('INSERT INTO t (v) VALUES (?)').run('a');
    assert.throws(() =>
      withTx(sqlite, () => {
        sqlite.prepare('INSERT INTO t (v) VALUES (?)').run('b');
        sqlite.prepare('INSERT INTO t (v) VALUES (?)').run('a');
      }),
    );
    const rows = sqlite.prepare('SELECT v FROM t ORDER BY v').all() as Array<{ v: string }>;
    assert.deepEqual(rows, [{ v: 'a' }]);
  } finally {
    sqlite.close();
  }
});

test('a second concurrent writer waits and then succeeds', async () => {
  const { sqlite, file } = fixture();
  try {
    const worker = new Worker(
      `
      const { parentPort, workerData } = require('node:worker_threads');
      const Database = require('better-sqlite3');
      const db = new Database(workerData.file);
      db.pragma('busy_timeout = 5000');
      db.exec('BEGIN IMMEDIATE');
      parentPort.postMessage('locked');
      setTimeout(() => {
        db.prepare('INSERT INTO t (v) VALUES (?)').run('from-worker');
        db.exec('COMMIT');
        parentPort.postMessage('done');
      }, workerData.hold);
      `,
      { eval: true, workerData: { file, hold: 150 } },
    );

    await new Promise<void>((resolve) => worker.once('message', () => resolve()));
    const started = Date.now();
    withTx(sqlite, (tx) => {
      tx.sqlite.prepare('INSERT INTO t (v) VALUES (?)').run('from-main');
    });
    const waited = Date.now() - started;
    await new Promise<void>((resolve) => worker.once('message', () => resolve()));
    await worker.terminate();

    assert.ok(waited >= 50, `expected to wait for the lock, waited ${waited}ms`);
    const rows = sqlite.prepare('SELECT v FROM t ORDER BY v').all() as Array<{ v: string }>;
    assert.deepEqual(rows.map((r) => r.v), ['from-main', 'from-worker']);
  } finally {
    sqlite.close();
  }
});
