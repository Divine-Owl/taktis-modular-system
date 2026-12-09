import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createParty } from '@/core/parties/parties';
import { createNullAdapters } from '@/core/ports/null-adapters';
import { createOrderPort } from '@/modules/sales/ports/order';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
  });
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  const other = createParty(handle.sqlite, { name: 'Sari', phone: '081200000201', type: 'customer' }, TS).party;
  let seq = 0;
  const order = (input: { partyId?: string; status?: string; totalIdr?: number; createdAt?: Date; paidIdr?: number } = {}) => {
    const id = `o-${seq++}`;
    const ts = (input.createdAt ?? TS).toISOString();
    handle.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 'owner-1', ?, ?)`,
      )
      .run(
        id,
        `SO-${String(seq).padStart(4, '0')}`,
        input.partyId ?? party.id,
        input.status ?? 'confirmed',
        input.totalIdr ?? 100000,
        input.totalIdr ?? 100000,
        ts,
        ts,
      );
    if (input.paidIdr) {
      handle.sqlite
        .prepare(
          `INSERT INTO sales_payments (id, order_id, method, amount_idr, paid_at, recorded_by, created_at)
           VALUES (?, ?, 'transfer', ?, ?, 'owner-1', ?)`,
        )
        .run(`p-${id}`, id, input.paidIdr, ts, ts);
    }
    return id;
  };
  return { ...handle, party, other, order };
}

test('getStatus returns status, derived paid, fulfilled, total, and updated time', async () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const port = createOrderPort(sqlite);
    const id = order({ status: 'paid', totalIdr: 100000, paidIdr: 100000 });
    const result = await port.getStatus(id);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.data, {
      status: 'paid',
      paid: true,
      fulfilled: false,
      total: 100000,
      updatedAt: TS.toISOString(),
    });

    const partial = order({ totalIdr: 100000, paidIdr: 40000 });
    const partialResult = await port.getStatus(partial);
    assert.equal(partialResult.ok, true);
    if (partialResult.ok) assert.equal(partialResult.data.paid, false);

    const nominal = order({ totalIdr: 100000 });
    const nominalResult = await port.getStatus(nominal);
    assert.equal(nominalResult.ok, true);
    if (nominalResult.ok) assert.equal(nominalResult.data.paid, false);
  } finally {
    cleanup();
  }
});

test('fulfilled reports true and an unknown order is unavailable', async () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const port = createOrderPort(sqlite);
    const id = order({ status: 'fulfilled', totalIdr: 50000, paidIdr: 50000 });
    const result = await port.getStatus(id);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.data.fulfilled, true);
      assert.equal(result.data.paid, true);
    }

    const missing = await port.getStatus('nope');
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.reason, 'unavailable');
  } finally {
    cleanup();
  }
});

test('listByParty orders newest first and respects the limit', async () => {
  const { sqlite, party, other, order, cleanup } = fixture();
  try {
    const port = createOrderPort(sqlite);
    const older = order({ createdAt: new Date('2026-12-01T00:00:00.000Z'), totalIdr: 1000 });
    const newer = order({ createdAt: new Date('2026-12-05T00:00:00.000Z'), totalIdr: 2000 });
    order({ partyId: other.id, createdAt: new Date('2026-12-06T00:00:00.000Z') });
    const newest = order({ createdAt: new Date('2026-12-07T00:00:00.000Z'), totalIdr: 3000 });

    const all = await port.listByParty(party.id, 10);
    assert.equal(all.ok, true);
    if (!all.ok) return;
    assert.deepEqual(
      all.data.map((row) => [row.orderId, row.total]),
      [
        [newest, 3000],
        [newer, 2000],
        [older, 1000],
      ],
    );
    assert.deepEqual(Object.keys(all.data[0]).sort(), ['createdAt', 'orderId', 'status', 'total']);
    assert.equal(all.data[0].createdAt, new Date('2026-12-07T00:00:00.000Z').toISOString());

    const limited = await port.listByParty(party.id, 2);
    assert.equal(limited.ok, true);
    if (limited.ok) assert.equal(limited.data.length, 2);
  } finally {
    cleanup();
  }
});

test('the null adapter answers unavailable when Sales is absent', async () => {
  const { order: nullPort } = createNullAdapters();
  const status = await nullPort.getStatus('o-1');
  assert.equal(status.ok, false);
  if (!status.ok) {
    assert.equal(status.reason, 'unavailable');
    assert.match(status.message ?? '', /sales is not installed/);
  }
  const list = await nullPort.listByParty('p-1', 10);
  assert.equal(list.ok, false);
  if (!list.ok) assert.equal(list.reason, 'unavailable');
});
