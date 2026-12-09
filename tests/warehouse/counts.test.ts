import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { adjustStock } from '@/modules/warehouse/adjustments';
import { createCount, getCount, listCountLines, postCount } from '@/modules/warehouse/counts';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { getLevel, postMovement } from '@/modules/warehouse/ledger';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'warehouse', dir: WH_DIR },
    ],
  });
  const a = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', hppIdr: 1000 }, TS);
  const b = createProduct(handle.sqlite, { sku: 'K-2', name: 'Benang', hppIdr: 200 }, TS);
  return { ...handle, a, b, locationId: DEFAULT_LOCATION_ID };
}

function stock(sqlite: ReturnType<typeof fixture>['sqlite'], productId: string, qty: number, key: string) {
  return withTx(sqlite, (tx) =>
    postMovement(
      tx,
      {
        productId,
        locationId: DEFAULT_LOCATION_ID,
        delta: qty,
        reason: 'opening',
        sourceType: 'test',
        sourceId: 't',
        idempotencyKey: key,
        actorUserId: 'owner-1',
      },
      TS,
    ),
  );
}

test('an adjustment requires a known reason and writes one movement plus one audit row', () => {
  const { sqlite, a, locationId, cleanup } = fixture();
  try {
    const rejected = adjustStock(sqlite, {
      productId: a.id,
      locationId,
      delta: -1,
      reason: 'because' as never,
      actorUserId: 'owner-1',
      idempotencyKey: 'adj-bad',
    } as never);
    assert.equal(rejected.ok, false);

    const accepted = adjustStock(sqlite, {
      productId: a.id,
      locationId,
      delta: 4,
      reason: 'correction',
      actorUserId: 'owner-1',
      idempotencyKey: 'adj-1',
    });
    assert.equal(accepted.ok, true);
    const movements = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number };
    assert.equal(movements.n, 1);
    const audits = sqlite
      .prepare("SELECT action, module_id, metadata FROM core_audit_logs WHERE action = 'warehouse.stock.adjusted'")
      .all() as Array<{ action: string; module_id: string; metadata: string }>;
    assert.equal(audits.length, 1);
    assert.equal(audits[0].module_id, 'warehouse');
    assert.match(audits[0].metadata, /correction/);

    const replay = adjustStock(sqlite, {
      productId: a.id,
      locationId,
      delta: 4,
      reason: 'correction',
      actorUserId: 'owner-1',
      idempotencyKey: 'adj-1',
    });
    assert.equal(replay.ok, true);
    const auditsAfter = sqlite.prepare('SELECT COUNT(*) AS n FROM core_audit_logs').get() as { n: number };
    assert.equal(auditsAfter.n, 1, 'a replay writes no second audit row');
  } finally {
    cleanup();
  }
});

test('a count computes variance as counted minus expected and posts once', () => {
  const { sqlite, a, b, locationId, cleanup } = fixture();
  try {
    stock(sqlite, a.id, 10, 'open-a');
    stock(sqlite, b.id, 10, 'open-b');
    const csv = ['sku,counted_qty', 'K-1,15', 'K-2,6'].join('\n');
    const created = createCount(sqlite, { locationId, csv, startedBy: 'owner-1' }, TS);
    assert.equal(created.ok, true, created.ok ? '' : created.message);
    if (!created.ok) return;

    const lines = new Map(listCountLines(sqlite, created.data.countId).map((line) => [line.product_id, line]));
    assert.deepEqual(
      [lines.get(a.id)?.expected_qty, lines.get(a.id)?.counted_qty, lines.get(a.id)?.variance],
      [10, 15, 5],
    );
    assert.deepEqual(
      [lines.get(b.id)?.expected_qty, lines.get(b.id)?.counted_qty, lines.get(b.id)?.variance],
      [10, 6, -4],
    );

    const posted = postCount(sqlite, { countId: created.data.countId, actorUserId: 'owner-1' }, TS);
    assert.equal(posted.ok, true);
    if (posted.ok) assert.equal(posted.data.posted, 2);
    assert.equal(getLevel(sqlite, locationId, a.id)?.on_hand, 15);
    assert.equal(getLevel(sqlite, locationId, b.id)?.on_hand, 6);
    assert.equal(getCount(sqlite, created.data.countId)?.status, 'posted');

    const again = postCount(sqlite, { countId: created.data.countId, actorUserId: 'owner-1' }, TS);
    assert.equal(again.ok, false);
    if (!again.ok) assert.match(again.message ?? '', /already posted/);
    const movements = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number };
    assert.equal(movements.n, 4);
  } finally {
    cleanup();
  }
});

test('importing the same count file twice is rejected by file hash', () => {
  const { sqlite, a, locationId, cleanup } = fixture();
  try {
    stock(sqlite, a.id, 3, 'open');
    const csv = 'sku,counted_qty\nK-1,3\n';
    const first = createCount(sqlite, { locationId, csv, startedBy: 'owner-1' }, TS);
    assert.equal(first.ok, true);

    const second = createCount(sqlite, { locationId, csv, startedBy: 'owner-2' }, TS);
    assert.equal(second.ok, false);
    if (!second.ok) {
      assert.equal(second.reason, 'conflict');
      assert.match(second.message ?? '', /already imported/);
    }
    const counts = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_counts').get() as { n: number };
    assert.equal(counts.n, 1);
  } finally {
    cleanup();
  }
});

test('a count with an unknown SKU writes no header and no lines', () => {
  const { sqlite, locationId, cleanup } = fixture();
  try {
    const result = createCount(sqlite, {
      locationId,
      csv: 'sku,counted_qty\nNOPE,1\n',
      startedBy: 'owner-1',
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message ?? '', /row 2: unknown sku/);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_counts').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});
