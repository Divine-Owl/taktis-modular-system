import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { getLevel, postMovement } from '@/modules/warehouse/ledger';
import { availabilityOf, getReservation, releaseInTx, reserveInTx } from '@/modules/warehouse/reservations';
import { createStockPort } from '@/modules/warehouse/ports/stock';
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
  withTx(handle.sqlite, (tx) =>
    postMovement(
      tx,
      {
        productId: product.id,
        locationId: DEFAULT_LOCATION_ID,
        delta: 10,
        reason: 'opening',
        sourceType: 'test',
        sourceId: 't',
        idempotencyKey: 'open',
        actorUserId: 'owner-1',
      },
      TS,
    ),
  );
  return { ...handle, product, locationId: DEFAULT_LOCATION_ID };
}

test('reserve reduces available but not on hand, and release restores it', () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    const reserved = withTx(sqlite, (tx) =>
      reserveInTx(
        tx,
        { refType: 'sales_order', refId: 'o-1', locationId, items: [{ productId: product.id, qty: 4 }], idempotencyKey: 'r-1' },
        TS,
      ),
    );
    assert.equal(reserved.ok, true);

    const level = getLevel(sqlite, locationId, product.id);
    assert.equal(level?.on_hand, 10);
    assert.equal(level?.reserved, 4);
    assert.deepEqual(availabilityOf(sqlite, product.id, locationId), { onHand: 10, reserved: 4, available: 6 });

    const released = withTx(sqlite, (tx) => releaseInTx(tx, reserved.ok ? reserved.data.reservationId : '', TS));
    assert.equal(released.ok, true);
    assert.equal(getLevel(sqlite, locationId, product.id)?.reserved, 0);
    assert.equal(getLevel(sqlite, locationId, product.id)?.on_hand, 10);
  } finally {
    cleanup();
  }
});

test('consume posts one outbound movement and clears both counters', () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    const port = createStockPort(sqlite);
    const reserved = withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'sales_order', refId: 'o-1', locationId, items: [{ productId: product.id, qty: 3 }], idempotencyKey: 'r-1' },
        tx,
      ),
    );
    assert.equal(reserved.ok, true);
    if (!reserved.ok) return;

    const consumed = withTx(sqlite, (tx) => port.consume(reserved.data.reservationId, tx));
    assert.equal(consumed.ok, true);
    const level = getLevel(sqlite, locationId, product.id);
    assert.equal(level?.on_hand, 7);
    assert.equal(level?.reserved, 0);
    assert.equal(getReservation(sqlite, reserved.data.reservationId)?.status, 'consumed');
    const movements = sqlite.prepare("SELECT COUNT(*) AS n FROM wh_stock_movements WHERE reason = 'reservation_consume'").get() as {
      n: number;
    };
    assert.equal(movements.n, 1);

    const again = withTx(sqlite, (tx) => port.consume(reserved.data.reservationId, tx));
    assert.equal(again.ok, false);
  } finally {
    cleanup();
  }
});

test('two reserves for the same stock produce one success and one typed conflict', () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    const port = createStockPort(sqlite);
    const first = withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'sales_order', refId: 'o-1', locationId, items: [{ productId: product.id, qty: 6 }], idempotencyKey: 'r-1' },
        tx,
      ),
    );
    const second = withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'sales_order', refId: 'o-2', locationId, items: [{ productId: product.id, qty: 6 }], idempotencyKey: 'r-2' },
        tx,
      ),
    );
    assert.equal(first.ok, true);
    assert.equal(second.ok, false);
    if (!second.ok) {
      assert.equal(second.reason, 'conflict');
      assert.match(second.message ?? '', /insufficient stock/);
    }
    assert.equal(getLevel(sqlite, locationId, product.id)?.reserved, 6);
    const reservations = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number };
    assert.equal(reservations.n, 1);
  } finally {
    cleanup();
  }
});

test('availability matches on hand minus reserved through the port', async () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    const port = createStockPort(sqlite);
    withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'production_batch', refId: 'b-1', locationId, items: [{ productId: product.id, qty: 2 }], idempotencyKey: 'r-1' },
        tx,
      ),
    );
    const available = await port.getAvailability(product.id, locationId);
    assert.equal(available.ok, true);
    if (available.ok) assert.deepEqual(available.data, { onHand: 10, reserved: 2, available: 8 });

    const missing = await port.getAvailability(product.id, 'loc-nope');
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.reason, 'conflict');
  } finally {
    cleanup();
  }
});

test('every mutating call requires a location and an empty reservation is rejected', () => {
  const { sqlite, product, cleanup } = fixture();
  try {
    const port = createStockPort(sqlite);
    const noLocation = withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'sales_order', refId: 'o-1', locationId: '', items: [{ productId: product.id, qty: 1 }], idempotencyKey: 'r-1' },
        tx,
      ),
    );
    assert.equal(noLocation.ok, false);
    if (!noLocation.ok) assert.match(noLocation.message ?? '', /unknown location/);

    const empty = withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'sales_order', refId: 'o-1', locationId: DEFAULT_LOCATION_ID, items: [], idempotencyKey: 'r-2' },
        tx,
      ),
    );
    assert.equal(empty.ok, false);
  } finally {
    cleanup();
  }
});

test('replaying a reservation key returns the same reservation and writes once', () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    const port = createStockPort(sqlite);
    const input = {
      refType: 'sales_order' as const,
      refId: 'o-1',
      locationId,
      items: [{ productId: product.id, qty: 5 }],
      idempotencyKey: 'same',
    };
    const first = withTx(sqlite, (tx) => port.reserve(input, tx));
    const second = withTx(sqlite, (tx) => port.reserve(input, tx));
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (first.ok && second.ok) assert.equal(first.data.reservationId, second.data.reservationId);
    const rows = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number };
    assert.equal(rows.n, 1);
    assert.equal(getLevel(sqlite, locationId, product.id)?.reserved, 5);
  } finally {
    cleanup();
  }
});

test('receive posts an inbound movement with the given reason and reference', () => {
  const { sqlite, product, locationId, cleanup } = fixture();
  try {
    const port = createStockPort(sqlite);
    const result = withTx(sqlite, (tx) =>
      port.receive(
        {
          productId: product.id,
          locationId,
          qty: 5,
          reason: 'supplier_receipt',
          refType: 'warehouse_receipt',
          refId: 'rc-1',
          idempotencyKey: 'rc-1',
        },
        tx,
      ),
    );
    assert.equal(result.ok, true);
    assert.equal(getLevel(sqlite, locationId, product.id)?.on_hand, 15);
    const movement = sqlite.prepare('SELECT * FROM wh_stock_movements WHERE idempotency_key = ?').get('rc-1') as {
      delta: number;
      reason: string;
      source_id: string;
    };
    assert.deepEqual([movement.delta, movement.reason, movement.source_id], [5, 'supplier_receipt', 'rc-1']);
  } finally {
    cleanup();
  }
});
