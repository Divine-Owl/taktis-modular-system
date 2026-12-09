import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { createParty } from '@/core/parties/parties';
import {
  ALLOWED_TRANSITIONS,
  canTransition,
  currentStatus,
  transitionOrder,
} from '@/modules/sales/status';
import type { OrderStatus } from '@/modules/sales/schema';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');

const STATES: OrderStatus[] = ['draft', 'confirmed', 'paid', 'fulfilled', 'cancelled'];

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
  });
  const product = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  let seq = 0;
  const order = (status: OrderStatus): string => {
    const id = `o-${seq++}`;
    handle.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 50000, 50000, 20000, 'owner-1', ?, ?)`,
      )
      .run(id, `SO-${String(seq).padStart(4, '0')}`, party.id, status, TS.toISOString(), TS.toISOString());
    return id;
  };
  return { ...handle, product, party, order };
}

test('the allowed matrix matches the documented one', () => {
  assert.deepEqual(ALLOWED_TRANSITIONS, {
    draft: ['confirmed', 'cancelled'],
    confirmed: ['paid', 'cancelled'],
    paid: ['fulfilled', 'cancelled'],
    fulfilled: [],
    cancelled: [],
  });
  for (const from of STATES) {
    for (const to of STATES) {
      const expected: boolean = ALLOWED_TRANSITIONS[from].includes(to);
      assert.equal(canTransition(from, to), expected, `${from} -> ${to}`);
    }
  }
});

test('every allowed transition applies and stamps its timestamp', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order('draft');
    for (const to of ['confirmed', 'paid', 'fulfilled'] as OrderStatus[]) {
      const result = transitionOrder(sqlite, { orderId: id, to, actorUserId: 'owner-1' }, TS);
      assert.equal(result.ok, true, result.ok ? '' : result.message);
    }
    const row = sqlite.prepare('SELECT * FROM sales_orders WHERE id = ?').get(id) as Record<string, string>;
    assert.equal(row.status, 'fulfilled');
    assert.equal(row.confirmed_at, TS.toISOString());
    assert.equal(row.paid_at, TS.toISOString());
    assert.equal(row.fulfilled_at, TS.toISOString());
    assert.equal(currentStatus(sqlite, id), 'fulfilled');
  } finally {
    cleanup();
  }
});

test('every illegal transition returns conflict and writes nothing', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    for (const from of STATES) {
      for (const to of STATES) {
        if (canTransition(from, to)) continue;
        const id = order(from);
        const before = sqlite.prepare('SELECT * FROM sales_orders WHERE id = ?').get(id) as Record<string, unknown>;
        const result = transitionOrder(
          sqlite,
          { orderId: id, to, actorUserId: 'owner-1', reason: to === 'cancelled' ? 'test' : null },
          TS,
        );
        assert.equal(result.ok, false, `${from} -> ${to}`);
        if (!result.ok) {
          assert.equal(result.reason, 'conflict');
          assert.match(result.message ?? '', /illegal transition/);
        }
        const after = sqlite.prepare('SELECT * FROM sales_orders WHERE id = ?').get(id) as Record<string, unknown>;
        assert.deepEqual(after, before);
      }
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_audit_logs').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('cancelled is terminal and pre-fulfilment cancellation needs a reason', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order('draft');
    const noReason = transitionOrder(sqlite, { orderId: id, to: 'cancelled', actorUserId: 'owner-1' }, TS);
    assert.equal(noReason.ok, false);
    if (!noReason.ok) assert.match(noReason.message ?? '', /reason/);

    const cancelled = transitionOrder(
      sqlite,
      { orderId: id, to: 'cancelled', actorUserId: 'owner-1', reason: 'pembeli batal' },
      TS,
    );
    assert.equal(cancelled.ok, true);
    const row = sqlite.prepare('SELECT * FROM sales_orders WHERE id = ?').get(id) as Record<string, string>;
    assert.equal(row.status, 'cancelled');
    assert.equal(row.cancel_reason, 'pembeli batal');
    assert.equal(row.cancelled_at, TS.toISOString());

    for (const to of ['confirmed', 'paid', 'fulfilled', 'cancelled'] as OrderStatus[]) {
      assert.equal(
        transitionOrder(sqlite, { orderId: id, to, actorUserId: 'owner-1', reason: 'x' }, TS).ok,
        false,
        `cancelled -> ${to}`,
      );
    }
  } finally {
    cleanup();
  }
});

test('fulfilled is terminal and there is no returned state', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order('fulfilled');
    for (const to of STATES) {
      assert.equal(transitionOrder(sqlite, { orderId: id, to, actorUserId: 'owner-1' }, TS).ok, false, `fulfilled -> ${to}`);
    }
    assert.equal(STATES.includes('returned' as OrderStatus), false);
    assert.throws(
      () => sqlite.prepare("UPDATE sales_orders SET status = 'returned' WHERE id = ?").run(id),
      /CHECK/,
    );
  } finally {
    cleanup();
  }
});

test('a transition enqueues one notification row per change', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order('draft');
    transitionOrder(sqlite, { orderId: id, to: 'confirmed', actorUserId: 'owner-1' }, TS);
    transitionOrder(sqlite, { orderId: id, to: 'cancelled', actorUserId: 'owner-1', reason: 'batal' }, TS);
    const rows = sqlite.prepare('SELECT event FROM core_outbox ORDER BY event').all() as Array<{ event: string }>;
    assert.deepEqual(rows.map((row) => row.event), ['sales.order.cancelled', 'sales.order.confirmed']);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_audit_logs').get() as { n: number }).n, 2);
  } finally {
    cleanup();
  }
});
