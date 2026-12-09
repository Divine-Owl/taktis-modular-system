import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { activeBatchCount, batchYield, isOverdue, overdueBatchCount, stageBoard } from '@/modules/production/yield';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const PROD_DIR = join(import.meta.dirname, '../../drizzle/production');
const TS = new Date('2026-12-10T10:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'production', dir: PROD_DIR },
    ],
  });
  const kursi = createProduct(handle.sqlite, { sku: 'F-1', name: 'Kursi', priceIdr: 300000, hppIdr: 200000 }, TS);
  const bom = handle.sqlite
    .prepare('INSERT INTO prod_boms (id, product_id, active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)')
    .run('bom-1', kursi.id, TS.toISOString(), TS.toISOString());
  assert.ok(bom);
  const insert = handle.sqlite.prepare(
    `INSERT INTO prod_batches
      (id, code, product_id, bom_id, target_qty, actual_qty, stage, due_date, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'bom-1', ?, ?, ?, ?, 'owner-1', ?, ?)`,
  );
  const add = (input: {
    id: string;
    code?: string;
    targetQty?: number;
    actualQty?: number | null;
    stage?: string;
    dueDate?: string | null;
  }) => {
    insert.run(
      input.id,
      input.code ?? input.id.toUpperCase(),
      kursi.id,
      input.targetQty ?? 10,
      input.actualQty ?? null,
      input.stage ?? 'queued',
      input.dueDate ?? null,
      TS.toISOString(),
      TS.toISOString(),
    );
  };
  return { ...handle, kursi, add };
}

test('variance equals actual minus target and yield is basis points', () => {
  const { sqlite, add, cleanup } = fixture();
  try {
    add({ id: 'b1', actualQty: 9, stage: 'completed' });
    add({ id: 'b2', targetQty: 4, actualQty: 5, stage: 'completed' });
    add({ id: 'b3', stage: 'in_progress' });

    const under = batchYield(sqlite, 'b1');
    assert.equal(under?.variance, -1);
    assert.equal(under?.yieldBp, 9000);
    assert.equal(under?.completed, true);

    const over = batchYield(sqlite, 'b2');
    assert.equal(over?.variance, 1);
    assert.equal(over?.yieldBp, 12500);

    const open = batchYield(sqlite, 'b3');
    assert.equal(open?.variance, null);
    assert.equal(open?.yieldBp, null);
    assert.equal(open?.completed, false);

    assert.equal(batchYield(sqlite, 'missing'), null);
  } finally {
    cleanup();
  }
});

test('the overdue flag follows the due date and only active stages count', () => {
  const { sqlite, add, cleanup } = fixture();
  try {
    add({ id: 'late', dueDate: '2026-12-09' });
    add({ id: 'today', dueDate: '2026-12-10' });
    add({ id: 'future', dueDate: '2026-12-11' });
    add({ id: 'nodate' });
    add({ id: 'done', dueDate: '2026-12-01', stage: 'completed' });
    add({ id: 'cancelled', dueDate: '2026-12-01', stage: 'cancelled' });

    assert.equal(isOverdue({ stage: 'queued', due_date: '2026-12-09' }, TS), true);
    assert.equal(isOverdue({ stage: 'in_progress', due_date: '2026-12-09' }, TS), true);
    assert.equal(isOverdue({ stage: 'qc', due_date: '2026-12-09' }, TS), true);
    assert.equal(isOverdue({ stage: 'completed', due_date: '2026-12-09' }, TS), false);
    assert.equal(isOverdue({ stage: 'queued', due_date: '2026-12-10' }, TS), false);
    assert.equal(isOverdue({ stage: 'queued', due_date: null }, TS), false);

    const board = stageBoard(sqlite, TS);
    const byId = new Map(board.flatMap((column) => column.batches).map((batch) => [batch.id, batch]));
    assert.equal(byId.get('late')?.overdue, true);
    assert.equal(byId.get('today')?.overdue, false);
    assert.equal(byId.get('future')?.overdue, false);
    assert.equal(byId.get('nodate')?.overdue, false);
    assert.equal(byId.get('done')?.overdue, false);

    assert.equal(activeBatchCount(sqlite), 4);
    assert.equal(overdueBatchCount(sqlite, TS), 1);
  } finally {
    cleanup();
  }
});

test('the board groups every batch under its stage in due-date order', () => {
  const { sqlite, kursi, add, cleanup } = fixture();
  try {
    add({ id: 'q2', dueDate: '2026-12-15' });
    add({ id: 'q1', dueDate: '2026-12-12' });
    add({ id: 'p1', stage: 'in_progress', dueDate: '2026-12-14' });
    add({ id: 'c1', stage: 'completed', actualQty: 10 });

    const board = stageBoard(sqlite, TS);
    assert.deepEqual(
      board.map((column) => column.stage),
      ['queued', 'in_progress', 'qc', 'completed', 'cancelled'],
    );
    assert.deepEqual(
      board.find((column) => column.stage === 'queued')?.batches.map((batch) => batch.id),
      ['q1', 'q2'],
    );
    assert.deepEqual(
      board.find((column) => column.stage === 'in_progress')?.batches.map((batch) => batch.id),
      ['p1'],
    );
    assert.deepEqual(
      board.find((column) => column.stage === 'completed')?.batches.map((batch) => batch.actualQty),
      [10],
    );
    assert.equal(board.find((column) => column.stage === 'qc')?.batches.length, 0);

    const first = board[0].batches[0];
    assert.equal(first.productId, kursi.id);
    assert.equal(first.productName, 'Kursi');
    assert.equal(first.targetQty, 10);
    assert.equal(first.assigneeName, null);
  } finally {
    cleanup();
  }
});

test('the stage board is a list with buttons, never a drag board', async () => {
  const page = await readFile(join(import.meta.dirname, '../../src/app/(app)/production/page.tsx'), 'utf8');
  assert.match(page, /stageBoard/);
  assert.match(page, /Produksi/);
  assert.equal(/draggable|dnd-kit|react-beautiful-dnd|@hello-pangea/i.test(page), false);
});
