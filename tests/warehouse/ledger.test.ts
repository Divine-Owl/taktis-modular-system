import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { getLevel, movementSum, postMovement } from '@/modules/warehouse/ledger';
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
  const product = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', hppIdr: 1000 }, TS);
  return { ...handle, product, locationId: DEFAULT_LOCATION_ID };
}

let seq = 0;
function move(
  sqlite: ReturnType<typeof fixture>['sqlite'],
  productId: string,
  locationId: string,
  delta: number,
  key = `mv-${seq++}`,
) {
  return withTx(sqlite, (tx) =>
    postMovement(
      tx,
      {
        productId,
        locationId,
        delta,
        reason: delta > 0 ? 'receive' : 'adjustment',
        sourceType: 'test',
        sourceId: 't1',
        idempotencyKey: key,
        actorUserId: 'owner-1',
      },
      TS,
    ),
  );
}

test('the level equals the sum of movements after a randomized sequence', () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    let seed = 42;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    let onHand = 0;
    for (let i = 0; i < 200; i += 1) {
      const roll = next();
      if (roll < 0.35 || onHand === 0) {
        const delta = 1 + Math.floor(roll * 20);
        const result = move(sqlite, product.id, locationId, delta);
        assert.equal(result.ok, true);
        onHand += delta;
      } else {
        const delta = -Math.min(onHand, 1 + Math.floor(roll * 10));
        const result = move(sqlite, product.id, locationId, delta);
        assert.equal(result.ok, true);
        onHand += delta;
      }
      assert.equal(getLevel(sqlite, locationId, product.id)?.on_hand, onHand);
    }
    assert.equal(onHand, movementSum(sqlite, locationId, product.id));
    const movements = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number };
    assert.equal(movements.n, 200);
  } finally {
    cleanup();
  }
});

test('replaying an idempotency key returns the stored movement and writes once', () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    const first = move(sqlite, product.id, locationId, 10, 'same-key');
    assert.equal(first.ok, true);
    if (first.ok) assert.equal(first.data.replayed, false);

    const second = move(sqlite, product.id, locationId, 10, 'same-key');
    assert.equal(second.ok, true);
    if (second.ok) {
      assert.equal(second.data.replayed, true);
      assert.equal(first.ok && first.data.movementId, second.data.movementId);
    }
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number };
    assert.equal(count.n, 1);
    assert.equal(getLevel(sqlite, locationId, product.id)?.on_hand, 10);
  } finally {
    cleanup();
  }
});

test('a rejected movement leaves no movement and no level change', () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    move(sqlite, product.id, locationId, 5);
    const before = getLevel(sqlite, locationId, product.id)?.on_hand;

    const rejected = move(sqlite, product.id, locationId, -6);
    assert.equal(rejected.ok, false);
    if (!rejected.ok) {
      assert.equal(rejected.reason, 'conflict');
      assert.match(rejected.message ?? '', /negative/);
    }
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number };
    assert.equal(count.n, 1);
    assert.equal(getLevel(sqlite, locationId, product.id)?.on_hand, before);
  } finally {
    cleanup();
  }
});

test('a zero delta and an unknown location are rejected', () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    const zero = move(sqlite, product.id, locationId, 0);
    assert.equal(zero.ok, false);
    const missing = move(sqlite, product.id, 'loc-nope', 1);
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.match(missing.message ?? '', /unknown location/);
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number };
    assert.equal(count.n, 0);
  } finally {
    cleanup();
  }
});
