import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { withTx } from '@/core/db/tx';
import { assertSafeInteger, formatIdr, splitIdr, taxIdr } from '@/core/money/money';
import { nextDocumentNumber } from '@/core/numbering/numbering';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');

function db() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

test('formatIdr groups thousands and keeps the sign outside Rp', () => {
  assert.equal(formatIdr(0), 'Rp0');
  assert.equal(formatIdr(1234567), 'Rp1.234.567');
  assert.equal(formatIdr(999), 'Rp999');
  assert.equal(formatIdr(-5000), '-Rp5.000');
});

test('splitIdr distributes the remainder to the earliest parts', () => {
  assert.deepEqual(splitIdr(7, 4), [2, 2, 2, 1]);
  assert.deepEqual(splitIdr(10, 3), [4, 3, 3]);
  assert.deepEqual(splitIdr(0, 3), [0, 0, 0]);
  assert.deepEqual(splitIdr(2, 5), [1, 1, 0, 0, 0]);
});

test('splitIdr mirrors for negatives and every line cancels its twin', () => {
  assert.deepEqual(splitIdr(-7, 4), [-2, -2, -2, -1]);
  for (let parts = 1; parts <= 9; parts += 1) {
    for (const total of [1, 5, 7, 10, 99, 1000]) {
      const positive = splitIdr(total, parts);
      const negative = splitIdr(-total, parts);
      assert.equal(positive.reduce((a, b) => a + b, 0), total);
      assert.equal(negative.reduce((a, b) => a + b, 0), -total);
      assert.deepEqual(
        positive.map((n) => (n === 0 ? 0 : -n)),
        negative,
      );
    }
  }
});

test('taxIdr applies the rate once and rounds half away from zero', () => {
  assert.equal(taxIdr(100000, 11), 11000);
  assert.equal(taxIdr(100, 2.5), 3);
  assert.equal(taxIdr(-100, 2.5), -3);
  assert.equal(taxIdr(1, 50), 1);
  assert.equal(taxIdr(-1, 50), -1);
  assert.equal(taxIdr(0, 11), 0);
  assert.equal(taxIdr(100000, 0), 0);
});

test('non-integer and unsafe inputs throw', () => {
  assert.throws(() => formatIdr(1.5), /safe integer/);
  assert.throws(() => splitIdr(1.5, 2), /safe integer/);
  assert.throws(() => splitIdr(10, 0), /positive integer/);
  assert.throws(() => taxIdr(1.5, 11), /safe integer/);
  assert.throws(() => taxIdr(100, -1), /between 0 and 100/);
  assert.throws(() => taxIdr(100, 101), /between 0 and 100/);
  assert.throws(() => assertSafeInteger(Number.MAX_SAFE_INTEGER + 2, 'x'), /safe integer/);
});

test('document numbers increment inside the caller transaction', () => {
  const { sqlite, cleanup } = db();
  try {
    const first = withTx(sqlite, (tx) => nextDocumentNumber(tx, { documentType: 'INV', prefix: 'INV/' }));
    const second = withTx(sqlite, (tx) => nextDocumentNumber(tx, { documentType: 'INV', prefix: 'INV/' }));
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(first.data.value, 'INV/0001');
    assert.equal(second.data.value, 'INV/0002');
    assert.equal(second.data.sequence, 2);

    const scoped = withTx(sqlite, (tx) => nextDocumentNumber(tx, { documentType: 'INV', scope: 'branch-2' }));
    assert.equal(scoped.ok, true);
    if (scoped.ok) assert.equal(scoped.data.sequence, 1);
  } finally {
    cleanup();
  }
});

test('a rolled back allocation does not burn a number', () => {
  const { sqlite, cleanup } = db();
  try {
    withTx(sqlite, (tx) => nextDocumentNumber(tx, { documentType: 'PO' }));
    assert.throws(() =>
      withTx(sqlite, (tx) => {
        nextDocumentNumber(tx, { documentType: 'PO' });
        throw new Error('rollback');
      }),
    );
    const next = withTx(sqlite, (tx) => nextDocumentNumber(tx, { documentType: 'PO' }));
    assert.equal(next.ok, true);
    if (next.ok) assert.equal(next.data.sequence, 2);
  } finally {
    cleanup();
  }
});

test('two connections allocating at the same time produce unique numbers', async () => {
  const { sqlite, file, cleanup } = db();
  try {
    const workerCode = `
      const { parentPort, workerData } = require('node:worker_threads');
      const Database = require('better-sqlite3');
      const db = new Database(workerData.file);
      db.pragma('busy_timeout = 5000');
      db.pragma('journal_mode = WAL');
      const out = [];
      for (let i = 0; i < workerData.count; i += 1) {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('INSERT OR IGNORE INTO core_sequences (document_type, scope, prefix, next_value) VALUES (?, ?, ?, 1)').run('SJ', '', '');
        const row = db.prepare('UPDATE core_sequences SET next_value = next_value + 1 WHERE document_type = ? AND scope = ? RETURNING next_value').get('SJ', '');
        db.exec('COMMIT');
        out.push(row.next_value - 1);
      }
      parentPort.postMessage(out);
    `;

    const runWorker = () =>
      new Promise<number[]>((resolve, reject) => {
        const worker = new Worker(workerCode, { eval: true, workerData: { file, count: 10 } });
        worker.once('message', (values: number[]) => {
          resolve(values);
          void worker.terminate();
        });
        worker.once('error', reject);
      });

    const [a, b] = await Promise.all([runWorker(), runWorker()]);
    const all = [...a, ...b].sort((x, y) => x - y);
    assert.equal(all.length, 20);
    assert.deepEqual(all, Array.from({ length: 20 }, (_, i) => i + 1));
    const stored = sqlite.prepare('SELECT next_value FROM core_sequences WHERE document_type = ?').get('SJ') as { next_value: number };
    assert.equal(stored.next_value, 21);
  } finally {
    cleanup();
  }
});
