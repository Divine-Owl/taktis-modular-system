import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { createNotificationPort, type Alert } from '@/core/notifications/notifications';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { createStockAlertHook, stockAlertKey } from '@/modules/warehouse/alerts';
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
  const product = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain Batik', hppIdr: 1000 }, TS);
  const sent: Alert[] = [];
  const port = createNotificationPort(handle.sqlite, { deliver: (alert) => sent.push(alert), now: () => TS });
  const hook = createStockAlertHook(port);
  let seq = 0;
  const move = (delta: number) =>
    withTx(handle.sqlite, (tx) =>
      postMovement(
        tx,
        {
          productId: product.id,
          locationId: DEFAULT_LOCATION_ID,
          delta,
          reason: delta > 0 ? 'receive' : 'adjustment',
          sourceType: 'test',
          sourceId: 't',
          idempotencyKey: `mv-${seq++}`,
          actorUserId: 'owner-1',
        },
        TS,
        hook,
      ),
    );
  return { ...handle, product, sent, move, locationId: DEFAULT_LOCATION_ID };
}

test('the alert fires once when available crosses below the threshold', () => {
  const { product, sent, move, cleanup, locationId, sqlite } = fixture();
  try {
    move(10);
    assert.equal(sent.length, 0);

    move(-4);
    assert.equal(getLevel(sqlite, locationId, product.id)?.on_hand, 6);
    assert.equal(sent.length, 0, '6 is at or above the default threshold of 5');

    move(-2);
    assert.equal(getLevel(sqlite, locationId, product.id)?.on_hand, 4);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].condition, 'stock_low');
    assert.equal(sent[0].conditionKey, `${locationId}:${product.id}`);
    assert.match(sent[0].title, /Kain Batik/);
  } finally {
    cleanup();
  }
});

test('further deductions below the threshold do not refire', () => {
  const { sent, move, cleanup, locationId, product, sqlite } = fixture();
  try {
    move(10);
    move(-6);
    assert.equal(sent.length, 1);

    move(-1);
    move(-1);
    move(-1);
    assert.equal(sent.length, 1);
    assert.equal(getLevel(sqlite, locationId, product.id)?.on_hand, 1);
    assert.equal(stockAlertKey(locationId, product.id), `stock_low:${locationId}:${product.id}`);
  } finally {
    cleanup();
  }
});

test('a restock to the threshold re-arms the alert', () => {
  const { sent, move, cleanup } = fixture();
  try {
    move(10);
    move(-6);
    assert.equal(sent.length, 1);

    move(3);
    assert.equal(sent.length, 1, 'restocking does not alert');

    move(-4);
    assert.equal(sent.length, 2, 'crossing again after a restock alerts again');
  } finally {
    cleanup();
  }
});

test('the alert goes through the notification port and records dedupe state', () => {
  const { sent, move, cleanup, sqlite, locationId, product } = fixture();
  try {
    move(10);
    move(-7);
    assert.equal(sent.length, 1);

    const state = sqlite
      .prepare('SELECT condition_key FROM core_alert_state WHERE condition_key = ?')
      .get(stockAlertKey(locationId, product.id)) as { condition_key: string } | undefined;
    assert.ok(state, 'the port wrote the dedupe row');
    assert.match(sent[0].body, /Tersedia 3, ambang 5/);
  } finally {
    cleanup();
  }
});

test('a per-location threshold replaces the default', () => {
  const { sent, move, cleanup, sqlite, locationId, product } = fixture();
  try {
    move(1);
    sqlite.prepare('UPDATE wh_stock_levels SET min_stock = 8 WHERE location_id = ? AND product_id = ?').run(locationId, product.id);
    move(9);
    move(-3);
    assert.equal(sent.length, 1, '7 crosses the custom threshold of 8');
  } finally {
    cleanup();
  }
});
