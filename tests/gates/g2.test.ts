import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { createNotificationPort, type Alert } from '@/core/notifications/notifications';
import { createParty } from '@/core/parties/parties';
import { adjustStock } from '@/modules/warehouse/adjustments';
import { createStockAlertHook } from '@/modules/warehouse/alerts';
import { createCount, postCount } from '@/modules/warehouse/counts';
import { DEFAULT_LOCATION_ID, createLocation } from '@/modules/warehouse/locations';
import { getLevel, movementSum, postMovement } from '@/modules/warehouse/ledger';
import { createStockPort } from '@/modules/warehouse/ports/stock';
import { importOpeningStock } from '@/modules/warehouse/import';
import { createReceipt } from '@/modules/warehouse/receipts';
import { getReservation, reserveInTx } from '@/modules/warehouse/reservations';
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
  const a = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', hppIdr: 1000, barcode: '8990000000001' }, TS);
  const b = createProduct(handle.sqlite, { sku: 'K-2', name: 'Benang', hppIdr: 250 }, TS);
  const supplier = createParty(handle.sqlite, { name: 'PT Tekstil', phone: '081200000100', type: 'supplier' }, TS).party;
  return { ...handle, a, b, supplier, locationId: DEFAULT_LOCATION_ID };
}

function seeded(seed: number) {
  let value = seed;
  return () => {
    value = (value * 1103515245 + 12345) % 2147483648;
    return value / 2147483648;
  };
}

test('the ledger invariant holds across adjustments, receipts, and reservations', () => {
  const { sqlite, a, b, supplier, cleanup } = fixture();
  try {
    const second = createLocation(sqlite, { name: 'Gudang Cabang' }, TS);
    const next = seeded(7);
    const locations = [DEFAULT_LOCATION_ID, second.id];
    let seq = 0;
    const post = (productId: string, locationId: string, delta: number) =>
      withTx(sqlite, (tx) =>
        postMovement(
          tx,
          {
            productId,
            locationId,
            delta,
            reason: delta > 0 ? 'receive' : 'adjustment',
            sourceType: 'gate',
            sourceId: 'g',
            idempotencyKey: `m-${seq++}`,
            actorUserId: 'owner-1',
          },
          TS,
        ),
      );

    post(a.id, locations[0], 50);
    post(b.id, locations[0], 50);
    post(a.id, locations[1], 50);
    post(b.id, locations[1], 50);

    for (let i = 0; i < 60; i += 1) {
      const product = next() < 0.5 ? a.id : b.id;
      const locationId = locations[next() < 0.5 ? 0 : 1];
      const roll = next();
      if (roll < 0.4) {
        post(product, locationId, 1 + Math.floor(next() * 5));
      } else if (roll < 0.6) {
        const level = getLevel(sqlite, locationId, product);
        const onHand = level?.on_hand ?? 0;
        if (onHand > 0) {
          const result = adjustStock(sqlite, {
            productId: product,
            locationId,
            delta: -Math.min(onHand, 1 + Math.floor(next() * 3)),
            reason: 'correction',
            actorUserId: 'owner-1',
            idempotencyKey: `adj-${seq++}`,
          });
          assert.equal(result.ok, true);
        }
      } else if (roll < 0.8) {
        const level = getLevel(sqlite, locationId, product);
        const available = (level?.on_hand ?? 0) - (level?.reserved ?? 0);
        if (available > 0) {
          const reservationId = seq++;
          const result = withTx(sqlite, (tx) =>
            reserveInTx(
              tx,
              {
                refType: 'sales_order',
                refId: `o-${reservationId}`,
                locationId,
                items: [{ productId: product, qty: 1 + Math.floor(next() * Math.min(available, 3)) }],
                idempotencyKey: `r-${reservationId}`,
              },
              TS,
            ),
          );
          assert.equal(result.ok, true, result.ok ? '' : result.message);
          if (result.ok) {
            const release = withTx(sqlite, (tx) =>
              createStockPort(sqlite).release(result.data.reservationId, tx),
            );
            assert.equal(release.ok, true, release.ok ? '' : release.message);
          }
        }
      } else {
        const level = getLevel(sqlite, locationId, product);
        const onHand = level?.on_hand ?? 0;
        if (onHand > 0) {
          const receipt = createReceipt(
            sqlite,
            {
              supplierPartyId: supplier.id,
              locationId,
              reference: `INV-${seq++}`,
              receivedBy: 'owner-1',
              lines: [{ productId: product, qty: 1 + Math.floor(next() * 4), unitCost: 100 }],
              idempotencyKey: `rc-${seq}`,
            },
            TS,
          );
          assert.equal(receipt.ok, true);
        }
      }
    }

    const levels = sqlite.prepare('SELECT * FROM wh_stock_levels').all() as Array<{
      location_id: string;
      product_id: string;
      on_hand: number;
      reserved: number;
    }>;
    assert.ok(levels.length >= 4);
    for (const level of levels) {
      assert.equal(level.on_hand, movementSum(sqlite, level.location_id, level.product_id));
      assert.equal(level.reserved, 0);
      assert.ok(level.on_hand >= 0);
    }
    const reserved = sqlite
      .prepare("SELECT COALESCE(SUM(l.qty), 0) AS n FROM wh_reservation_lines l JOIN wh_reservations r ON r.id = l.reservation_id WHERE r.status = 'open'")
      .get() as { n: number };
    assert.equal(reserved.n, 0);
  } finally {
    cleanup();
  }
});

test('two reserves for the same stock produce one success and one conflict', () => {
  const { sqlite, a, locationId, cleanup } = fixture();
  try {
    const port = createStockPort(sqlite);
    withTx(sqlite, (tx) =>
      postMovement(
        tx,
        {
          productId: a.id,
          locationId,
          delta: 5,
          reason: 'opening',
          sourceType: 'gate',
          sourceId: 'g',
          idempotencyKey: 'open',
          actorUserId: 'owner-1',
        },
        TS,
      ),
    );
    const first = withTx(sqlite, (tx) =>
      port.reserve(
        {
          refType: 'sales_order',
          refId: 'o-1',
          locationId,
          items: [{ productId: a.id, qty: 4 }],
          idempotencyKey: 'r-1',
        },
        tx,
      ),
    );
    const second = withTx(sqlite, (tx) =>
      port.reserve(
        {
          refType: 'sales_order',
          refId: 'o-2',
          locationId,
          items: [{ productId: a.id, qty: 4 }],
          idempotencyKey: 'r-2',
        },
        tx,
      ),
    );
    assert.equal(first.ok, true);
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.reason, 'conflict');
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_reservations').get() as { n: number }).n, 1);
    assert.equal(getLevel(sqlite, locationId, a.id)?.reserved, 4);
  } finally {
    cleanup();
  }
});

test('every stock call requires a real location', async () => {
  const { sqlite, a, locationId, cleanup } = fixture();
  try {
    const port = createStockPort(sqlite);
    const empty = withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'sales_order', refId: 'o-1', locationId: '', items: [{ productId: a.id, qty: 1 }], idempotencyKey: 'r-1' },
        tx,
      ),
    );
    const missing = withTx(sqlite, (tx) =>
      port.receive(
        {
          productId: a.id,
          locationId: 'loc-nope',
          qty: 1,
          reason: 'supplier_receipt',
          refType: 'warehouse_receipt',
          refId: 'rc-1',
          idempotencyKey: 'rc-1',
        },
        tx,
      ),
    );
    const read = await createStockPort(sqlite).getAvailability(a.id, 'loc-nope');
    assert.equal(empty.ok, false);
    assert.equal(missing.ok, false);
    assert.equal(read.ok, false);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('the low-stock alert fires on the edge and re-arms after a restock', () => {
  const { sqlite, a, locationId, cleanup } = fixture();
  try {
    const sent: Alert[] = [];
    const hook = createStockAlertHook(
      createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert), now: () => TS }),
    );
    let seq = 0;
    const move = (delta: number) =>
      withTx(sqlite, (tx) =>
        postMovement(
          tx,
          {
            productId: a.id,
            locationId,
            delta,
            reason: delta > 0 ? 'receive' : 'adjustment',
            sourceType: 'gate',
            sourceId: 'g',
            idempotencyKey: `mv-${seq++}`,
            actorUserId: 'owner-1',
          },
          TS,
          hook,
        ),
      );

    move(10);
    move(-6);
    assert.equal(sent.length, 1);
    move(-1);
    assert.equal(sent.length, 1);
    move(5);
    assert.equal(sent.length, 1);
    move(-5);
    assert.equal(sent.length, 2);
  } finally {
    cleanup();
  }
});

test('import boundaries: unknown rows are skipped, the file hash is one-shot', () => {
  const { sqlite, a, b, locationId, cleanup } = fixture();
  try {
    const csv = ['sku,quantity', 'K-1,4', 'NOPE,9', 'K-2,2'].join('\n');
    const first = importOpeningStock(sqlite, { csv, importedBy: 'owner-1' }, TS);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.data.imported, 2);
    assert.deepEqual(first.data.skipped, [{ row: 3, message: 'unknown sku: NOPE' }]);
    assert.equal(getLevel(sqlite, locationId, a.id)?.on_hand, 4);
    assert.equal(getLevel(sqlite, locationId, b.id)?.on_hand, 2);

    const replay = importOpeningStock(sqlite, { csv, importedBy: 'owner-2' }, TS);
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.reason, 'conflict');

    const count = createCount(
      sqlite,
      { locationId, csv: ['sku,counted_qty', 'K-1,4', 'K-2,2'].join('\n'), startedBy: 'owner-1' },
      TS,
    );
    assert.equal(count.ok, true);
    if (count.ok) assert.equal(postCount(sqlite, { countId: count.data.countId, actorUserId: 'owner-1' }, TS).ok, true);
  } finally {
    cleanup();
  }
});

test('the StockPort contract matches the documented shape', async () => {
  const { sqlite, a, locationId, cleanup } = fixture();
  try {
    const port = createStockPort(sqlite);
    const missing = await port.getAvailability(a.id, locationId);
    assert.deepEqual(missing, { ok: true, data: { onHand: 0, reserved: 0, available: 0 } });

    const reserved = withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'sales_order', refId: 'o-1', locationId, items: [{ productId: a.id, qty: 0 }], idempotencyKey: 'bad' },
        tx,
      ),
    );
    assert.equal(reserved.ok, false);

    const unavailable = withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'sales_order', refId: 'o-1', locationId, items: [{ productId: a.id, qty: 1 }], idempotencyKey: 'r-1' },
        tx,
      ),
    );
    assert.equal(unavailable.ok, false);
    if (!unavailable.ok) assert.equal(unavailable.reason, 'conflict');

    withTx(sqlite, (tx) =>
      port.receive(
        {
          productId: a.id,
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
    const replay = withTx(sqlite, (tx) =>
      port.receive(
        {
          productId: a.id,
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
    assert.equal(replay.ok, true);
    const available = await port.getAvailability(a.id, locationId);
    assert.deepEqual(available, { ok: true, data: { onHand: 5, reserved: 0, available: 5 } });

    const reservation = withTx(sqlite, (tx) =>
      port.reserve(
        { refType: 'sales_order', refId: 'o-2', locationId, items: [{ productId: a.id, qty: 2 }], idempotencyKey: 'r-2' },
        tx,
      ),
    );
    assert.equal(reservation.ok, true);
    if (!reservation.ok) return;
    assert.equal(getReservation(sqlite, reservation.data.reservationId)?.status, 'open');
    assert.equal(withTx(sqlite, (tx) => port.consume(reservation.data.reservationId, tx)).ok, true);
    assert.deepEqual(await port.getAvailability(a.id, locationId), {
      ok: true,
      data: { onHand: 3, reserved: 0, available: 3 },
    });
  } finally {
    cleanup();
  }
});
