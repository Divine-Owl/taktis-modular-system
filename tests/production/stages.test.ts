import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { createParty } from '@/core/parties/parties';
import { saveBom } from '@/modules/production/bom';
import { batchByCode, batchMaterials, createBatch, getBatch } from '@/modules/production/batches';
import { advanceStage, allowedTransition, stageLogs } from '@/modules/production/stages';
import type { Stage } from '@/modules/production/schema';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const PROD_DIR = join(import.meta.dirname, '../../drizzle/production');
const TS = new Date('2026-12-10T00:00:00.000Z');
const STAGES: Stage[] = ['queued', 'in_progress', 'qc', 'completed', 'cancelled'];

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'production', dir: PROD_DIR },
    ],
  });
  const kursi = createProduct(handle.sqlite, { sku: 'F-1', name: 'Kursi', priceIdr: 300000, hppIdr: 200000 }, TS);
  const kayu = createProduct(handle.sqlite, { sku: 'M-1', name: 'Kayu', priceIdr: 50000, hppIdr: 40000 }, TS);
  const saved = saveBom(
    handle.sqlite,
    { productId: kursi.id, lines: [{ componentProductId: kayu.id, qty: 4, scrapBp: 500, unit: 'batang' }] },
    TS,
  );
  assert.equal(saved.ok, true);
  const batch = (code?: string, now = TS) => {
    const result = createBatch(
      handle.sqlite,
      { productId: kursi.id, targetQty: 10, dueDate: '2026-12-20', actorUserId: 'owner-1', code },
      now,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) throw new Error('batch fixture failed');
    return result.data.batch;
  };
  return { ...handle, kursi, kayu, batch, actor: createParty(handle.sqlite, { name: 'Staf', phone: '081200000400' }, TS).party };
}

test('a batch copies the active BOM into planned material rows', () => {
  const { sqlite, kursi, kayu, batch, cleanup } = fixture();
  try {
    const created = batch();
    assert.match(created.code, /^B-\d{4}$/);
    assert.equal(created.stage, 'queued');
    assert.equal(created.product_id, kursi.id);
    assert.equal(created.target_qty, 10);
    assert.equal(created.due_date, '2026-12-20');

    const materials = batchMaterials(sqlite, created.id);
    assert.equal(materials.length, 1);
    assert.equal(materials[0].component_product_id, kayu.id);
    assert.equal(materials[0].planned_qty, 42);
    assert.equal(materials[0].reserved_qty, 0);
    assert.equal(materials[0].consumed_qty, 0);
  } finally {
    cleanup();
  }
});

test('the batch code is unique and a custom code is honoured', () => {
  const { sqlite, batch, cleanup } = fixture();
  try {
    const first = batch('BATCH-A');
    assert.equal(first.code, 'BATCH-A');
    assert.equal(batchByCode(sqlite, 'BATCH-A')?.id, first.id);

    const duplicate = createBatch(
      sqlite,
      { productId: first.product_id, targetQty: 1, actorUserId: 'owner-1', code: 'BATCH-A' },
      TS,
    );
    assert.equal(duplicate.ok, false);
    if (!duplicate.ok) {
      assert.equal(duplicate.reason, 'conflict');
      assert.match(duplicate.message ?? '', /already used/);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM prod_batches').get() as { n: number }).n, 1);
  } finally {
    cleanup();
  }
});

test('batch creation validates the product, BOM, qty, and blank code', () => {
  const { sqlite, kursi, batch, cleanup } = fixture();
  try {
    const noBom = createProduct(sqlite, { sku: 'F-9', name: 'Meja', priceIdr: 1000, hppIdr: 500 }, TS);
    const cases = [
      { productId: 'nope', targetQty: 1 },
      { productId: noBom.id, targetQty: 1 },
      { productId: kursi.id, targetQty: 0 },
      { productId: kursi.id, targetQty: -2 },
      { productId: kursi.id, targetQty: 1, code: '  ' },
    ];
    for (const input of cases) {
      const result = createBatch(sqlite, { ...input, actorUserId: 'owner-1' }, TS);
      assert.equal(result.ok, false, JSON.stringify(input));
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM prod_batches').get() as { n: number }).n, 0);
    const first = batch();
    assert.equal(getBatch(sqlite, first.id)?.id, first.id);
  } finally {
    cleanup();
  }
});

test('the allowed stage matrix moves forward, cancels, and needs a reason to go back', () => {
  assert.equal(allowedTransition('queued', 'in_progress'), true);
  assert.equal(allowedTransition('in_progress', 'qc'), true);
  assert.equal(allowedTransition('qc', 'completed'), true);
  assert.equal(allowedTransition('queued', 'qc'), false);
  assert.equal(allowedTransition('queued', 'completed'), false);
  assert.equal(allowedTransition('in_progress', 'queued'), false);
  assert.equal(allowedTransition('in_progress', 'queued', 'salah input'), true);
  assert.equal(allowedTransition('qc', 'in_progress'), false);
  assert.equal(allowedTransition('qc', 'in_progress', 'kualitas gagal'), true);
  assert.equal(allowedTransition('completed', 'in_progress', 'buka lagi'), false);
  assert.equal(allowedTransition('cancelled', 'queued', 'batal'), false);
  for (const stage of STAGES) {
    assert.equal(allowedTransition(stage, 'cancelled'), stage === 'completed' || stage === 'cancelled' ? false : true);
  }
});

test('every transition is logged once with the actor and cannot complete here', () => {
  const { sqlite, batch, cleanup } = fixture();
  try {
    const created = batch();
    const started = advanceStage(sqlite, { batchId: created.id, to: 'in_progress', actorUserId: 'owner-1' }, TS);
    assert.equal(started.ok, true);
    const qc = advanceStage(sqlite, { batchId: created.id, to: 'qc', actorUserId: 'staff-1', note: 'siap' }, TS);
    assert.equal(qc.ok, true);
    const back = advanceStage(
      sqlite,
      { batchId: created.id, to: 'in_progress', actorUserId: 'owner-1', reason: 'jahitan lepas' },
      TS,
    );
    assert.equal(back.ok, true);

    const logs = stageLogs(sqlite, created.id);
    assert.deepEqual(
      logs.map((log) => [log.from_stage, log.to_stage, log.actor_user_id]),
      [
        ['queued', 'in_progress', 'owner-1'],
        ['in_progress', 'qc', 'staff-1'],
        ['qc', 'in_progress', 'owner-1'],
      ],
    );
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM prod_stage_logs').get() as { n: number }).n, 3);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'production.stage.changed'").get() as { n: number }).n, 3);
    assert.equal(getBatch(sqlite, created.id)?.started_at, TS.toISOString());

    const complete = advanceStage(sqlite, { batchId: created.id, to: 'completed', actorUserId: 'owner-1' }, TS);
    assert.equal(complete.ok, false);
    if (!complete.ok) assert.match(complete.message ?? '', /completeBatch/);
  } finally {
    cleanup();
  }
});

test('an illegal or terminal transition writes nothing', () => {
  const { sqlite, batch, cleanup } = fixture();
  try {
    const created = batch();
    const skip = advanceStage(sqlite, { batchId: created.id, to: 'qc', actorUserId: 'owner-1' }, TS);
    assert.equal(skip.ok, false);
    if (!skip.ok) {
      assert.equal(skip.reason, 'conflict');
      assert.match(skip.message ?? '', /illegal transition/);
    }

    const cancelNoReason = advanceStage(sqlite, { batchId: created.id, to: 'cancelled', actorUserId: 'owner-1' }, TS);
    assert.equal(cancelNoReason.ok, false);
    if (!cancelNoReason.ok) assert.match(cancelNoReason.message ?? '', /reason/);

    advanceStage(sqlite, { batchId: created.id, to: 'cancelled', actorUserId: 'owner-1', reason: 'batal' }, TS);
    for (const to of STAGES) {
      const result = advanceStage(
        sqlite,
        { batchId: created.id, to, actorUserId: 'owner-1', reason: 'x' },
        TS,
      );
      assert.equal(result.ok, false, `cancelled -> ${to}`);
    }
    assert.equal(getBatch(sqlite, created.id)?.stage, 'cancelled');
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM prod_stage_logs').get() as { n: number }).n, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_audit_logs').get() as { n: number }).n, 2);
  } finally {
    cleanup();
  }
});
