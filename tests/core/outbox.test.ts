import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { POST as webhookRoute } from '@/app/api/webhooks/[provider]/route';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { resetDatabase, setDatabase } from '@/core/db/runtime';
import { createEventBus, makeEnvelope } from '@/core/events/bus';
import { backoffMs, claimDue, dispatchDue } from '@/core/outbox/dispatcher';
import { enqueueOutbox, getOutboxRow, outboxCount } from '@/core/outbox/outbox';
import { clearWebhookHandlers, handleInboundWebhook, registerWebhookHandler, webhookRowCount } from '@/core/webhooks/in';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');

function db() {
  const handle = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
  handle.sqlite
    .prepare('INSERT INTO core_businesses (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('business', 'Toko Uji', TS.toISOString(), TS.toISOString());
  return handle;
}

function envelope(id: string) {
  return makeEnvelope({
    event: 'sales.order.confirmed',
    data: { orderId: 'o-1', partyId: 'p-1', totalIdr: 1000 },
    moduleId: 'sales',
    eventId: id,
    occurredAt: TS.toISOString(),
  });
}

test('the bus delivers to every handler and unsubscribes', async () => {
  const bus = createEventBus();
  const seen: string[] = [];
  const off = bus.on('sales.order.confirmed', (event) => {
    seen.push(`a:${event.data.orderId}`);
  });
  bus.on('sales.order.confirmed', async (event) => {
    seen.push(`b:${event.data.totalIdr}`);
  });

  assert.equal(bus.handlerCount('sales.order.confirmed'), 2);
  await bus.emit(envelope('e1'));
  off();
  await bus.emit(envelope('e2'));

  assert.deepEqual(seen, ['a:o-1', 'b:1000', 'b:1000']);
  assert.equal(bus.handlerCount('sales.order.confirmed'), 1);
});

test('enqueueOutbox writes only when the transaction commits', () => {
  const { sqlite, cleanup } = db();
  try {
    assert.throws(() =>
      withTx(sqlite, (tx) => {
        enqueueOutbox(tx, envelope('rolled-back'), 'bus', TS);
        throw new Error('rollback');
      }),
    );
    assert.equal(outboxCount(sqlite), 0);

    withTx(sqlite, (tx) => enqueueOutbox(tx, envelope('kept'), 'bus', TS));
    assert.equal(outboxCount(sqlite), 1);
    assert.equal(outboxCount(sqlite, 'pending'), 1);
  } finally {
    cleanup();
  }
});

test('the dispatcher delivers a due row and marks it delivered', async () => {
  const { sqlite, cleanup } = db();
  try {
    withTx(sqlite, (tx) => enqueueOutbox(tx, envelope('e1'), 'bus', TS));
    const delivered: string[] = [];
    const report = await dispatchDue(sqlite, {
      now: TS,
      deliver: async (event) => {
        delivered.push(event.eventId);
      },
    });
    assert.deepEqual(report, { delivered: 1, retried: 0, dead: 0 });
    assert.deepEqual(delivered, ['e1']);
    assert.equal(getOutboxRow(sqlite, 'e1')?.status, 'delivered');
  } finally {
    cleanup();
  }
});

test('a failing delivery backs off, then dead-letters after five attempts', async () => {
  const { sqlite, cleanup } = db();
  try {
    withTx(sqlite, (tx) => enqueueOutbox(tx, envelope('e1'), 'bus', TS));
    const dead: string[] = [];
    let clock = TS.getTime();
    const deliver = async () => {
      throw new Error('provider down');
    };

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const report = await dispatchDue(sqlite, {
        now: new Date(clock),
        deliver,
        onDeadLetter: (row, error) => dead.push(`${row.id}:${error}`),
      });
      const row = getOutboxRow(sqlite, 'e1');
      assert.equal(row?.attempts, attempt);
      if (attempt < 5) {
        assert.equal(report.retried, 1);
        assert.equal(row?.status, 'pending');
        assert.equal(row?.next_attempt_at, new Date(clock + backoffMs(attempt)).toISOString());
        clock += backoffMs(attempt);
      } else {
        assert.equal(report.dead, 1);
        assert.equal(row?.status, 'dead');
      }
    }
    assert.deepEqual(dead, ['e1:provider down']);
    assert.equal(backoffMs(1), 1000);
    assert.equal(backoffMs(4), 8000);
  } finally {
    cleanup();
  }
});

test('a handler failure does not roll back the producing write', async () => {
  const { sqlite, cleanup } = db();
  try {
    const product = createProduct(sqlite, { sku: 'P-1', name: 'Produk', priceIdr: 1000 }, TS);
    withTx(sqlite, (tx) => enqueueOutbox(tx, envelope('e1'), 'bus', TS));

    await dispatchDue(sqlite, {
      now: TS,
      deliver: async () => {
        throw new Error('handler boom');
      },
    });

    const row = sqlite.prepare('SELECT id FROM core_products WHERE id = ?').get(product.id) as { id: string } | undefined;
    assert.equal(row?.id, product.id);
    assert.equal(getOutboxRow(sqlite, 'e1')?.status, 'pending');
  } finally {
    cleanup();
  }
});

test('a lease prevents a second claim until it expires', () => {
  const { sqlite, cleanup } = db();
  try {
    withTx(sqlite, (tx) => enqueueOutbox(tx, envelope('e1'), 'bus', TS));
    const first = claimDue(sqlite, TS, 30_000);
    assert.equal(first.length, 1);
    assert.equal(claimDue(sqlite, new Date(TS.getTime() + 1_000), 30_000).length, 0);
    const reclaimed = claimDue(sqlite, new Date(TS.getTime() + 31_000), 30_000);
    assert.equal(reclaimed.length, 1);
  } finally {
    cleanup();
  }
});

test('an inbound webhook runs once per idempotency key and replays the response', () => {
  const { sqlite, cleanup } = db();
  clearWebhookHandlers();
  try {
    let calls = 0;
    registerWebhookHandler('payment', ({ payload }) => {
      calls += 1;
      return { received: true, amount: (payload as { amount: number }).amount };
    });

    const first = handleInboundWebhook(sqlite, {
      provider: 'payment',
      idempotencyKey: 'wh-1',
      rawBody: '{"amount":5000}',
    }, TS);
    const second = handleInboundWebhook(sqlite, {
      provider: 'payment',
      idempotencyKey: 'wh-1',
      rawBody: '{"amount":5000}',
    }, TS);

    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    assert.deepEqual(first.response, { received: true, amount: 5000 });
    assert.deepEqual(second.response, first.response);
    assert.equal(calls, 1);
    assert.equal(webhookRowCount(sqlite, 'wh-1'), 1);
  } finally {
    clearWebhookHandlers();
    cleanup();
  }
});

test('the webhook route requires a key and returns the stored response on replay', async () => {
  const { sqlite, cleanup } = db();
  clearWebhookHandlers();
  const previousDb = process.env.DATABASE_URL;
  try {
    registerWebhookHandler('payment', () => ({ ok: true }));
    process.env.DATABASE_URL = (sqlite as unknown as { name: string }).name;
    setDatabase(sqlite, process.env.DATABASE_URL);

    const missing = await webhookRoute(
      new Request('http://localhost/api/webhooks/payment', { method: 'POST', body: '{}' }),
      { params: Promise.resolve({ provider: 'payment' }) },
    );
    assert.equal(missing.status, 400);

    const make = () =>
      webhookRoute(
        new Request('http://localhost/api/webhooks/payment', {
          method: 'POST',
          headers: { 'x-idempotency-key': 'route-1' },
          body: '{"x":1}',
        }),
        { params: Promise.resolve({ provider: 'payment' }) },
      );

    const first = await make();
    const second = await make();
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-replayed'), 'false');
    assert.equal(second.headers.get('x-replayed'), 'true');
    assert.deepEqual(await first.json(), { ok: true });
  } finally {
    resetDatabase();
    if (previousDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDb;
    clearWebhookHandlers();
    cleanup();
  }
});
