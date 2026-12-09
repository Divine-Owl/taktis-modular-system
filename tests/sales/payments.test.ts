import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { createFilePort } from '@/core/files/files';
import { createParty } from '@/core/parties/parties';
import * as payments from '@/modules/sales/payments';
import { listPayments, paymentSummary, recordPayment } from '@/modules/sales/payments';
import { getOrder } from '@/modules/sales/orders';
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
  const product = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  let seq = 0;
  const order = (totalIdr: number, status = 'confirmed'): string => {
    const id = `o-${seq++}`;
    handle.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'owner-1', ?, ?)`,
      )
      .run(id, `SO-${String(seq).padStart(4, '0')}`, party.id, status, totalIdr, totalIdr, 0, TS.toISOString(), TS.toISOString());
    return id;
  };
  return { ...handle, product, party, order };
}

function png(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
}

test('payments below the total leave the order confirmed and flagged partial', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(100000);
    const result = recordPayment(
      sqlite,
      {},
      { orderId: id, method: 'transfer', amountIdr: 40000, recordedBy: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.deepEqual(result.data.summary, {
      orderId: id,
      totalIdr: 100000,
      paidIdr: 40000,
      balanceIdr: 60000,
      state: 'partial',
    });
    assert.equal(getOrder(sqlite, id)?.status, 'confirmed');
    assert.deepEqual(paymentSummary(sqlite, id), result.data.summary);
  } finally {
    cleanup();
  }
});

test('an exact total moves the order to paid and emits the paid event once', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(100000);
    recordPayment(sqlite, {}, { orderId: id, method: 'transfer', amountIdr: 60000, recordedBy: 'owner-1' }, TS);
    const second = recordPayment(
      sqlite,
      {},
      { orderId: id, method: 'cash', amountIdr: 40000, recordedBy: 'owner-1' },
      TS,
    );
    assert.equal(second.ok, true, second.ok ? '' : second.message);

    assert.equal(getOrder(sqlite, id)?.status, 'paid');
    assert.equal(getOrder(sqlite, id)?.paid_at, TS.toISOString());
    assert.equal(paymentSummary(sqlite, id)?.state, 'paid');
    assert.equal(paymentSummary(sqlite, id)?.balanceIdr, 0);

    const outbox = sqlite
      .prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'sales.order.paid'")
      .get() as { n: number };
    assert.equal(outbox.n, 1);
    assert.equal(listPayments(sqlite, id).length, 2);
  } finally {
    cleanup();
  }
});

test('overpayment is flagged and keeps the paid status', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(100000);
    recordPayment(sqlite, {}, { orderId: id, method: 'transfer', amountIdr: 100000, recordedBy: 'owner-1' }, TS);
    const extra = recordPayment(
      sqlite,
      {},
      { orderId: id, method: 'transfer', amountIdr: 5000, recordedBy: 'owner-1' },
      TS,
    );
    assert.equal(extra.ok, true);
    if (!extra.ok) return;
    assert.equal(extra.data.summary.paidIdr, 105000);
    assert.equal(extra.data.summary.balanceIdr, -5000);
    assert.equal(extra.data.summary.state, 'overpaid');
    assert.equal(getOrder(sqlite, id)?.status, 'paid');
  } finally {
    cleanup();
  }
});

test('a proof image is stored through FilePort and linked to the payment', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(50000);
    const result = recordPayment(
      sqlite,
      { files: createFilePort(sqlite) },
      {
        orderId: id,
        method: 'transfer',
        amountIdr: 50000,
        recordedBy: 'owner-1',
        proof: { filename: 'bukti.png', mimeType: 'image/png', bytes: png() },
      },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    const row = sqlite.prepare('SELECT proof_file_id FROM sales_payments WHERE id = ?').get(result.data.paymentId) as {
      proof_file_id: string | null;
    };
    assert.ok(row.proof_file_id);
    const file = sqlite.prepare('SELECT module_id, filename, mime_type FROM core_files WHERE id = ?').get(row.proof_file_id) as {
      module_id: string;
      filename: string;
      mime_type: string;
    };
    assert.deepEqual(file, { module_id: 'sales', filename: 'bukti.png', mime_type: 'image/png' });
  } finally {
    cleanup();
  }
});

test('a proof without a file port is refused', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(50000);
    const result = recordPayment(
      sqlite,
      {},
      {
        orderId: id,
        method: 'transfer',
        amountIdr: 50000,
        recordedBy: 'owner-1',
        proof: { filename: 'bukti.png', mimeType: 'image/png', bytes: png() },
      },
      TS,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'unavailable');
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_payments').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('a draft, cancelled, or fulfilled order takes no payment', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    for (const status of ['draft', 'cancelled', 'fulfilled']) {
      const id = order(50000, status);
      const result = recordPayment(
        sqlite,
        {},
        { orderId: id, method: 'cash', amountIdr: 10000, recordedBy: 'owner-1' },
        TS,
      );
      assert.equal(result.ok, false, status);
      if (!result.ok) assert.equal(result.reason, 'conflict');
    }
    const invalid = recordPayment(
      sqlite,
      {},
      { orderId: order(50000), method: 'cash', amountIdr: 0, recordedBy: 'owner-1' },
      TS,
    );
    assert.equal(invalid.ok, false);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_payments').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('deleting a payment is not exposed', () => {
  assert.equal('deletePayment' in payments, false);
  assert.equal('removePayment' in payments, false);
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order(50000);
    recordPayment(sqlite, {}, { orderId: id, method: 'cash', amountIdr: 50000, recordedBy: 'owner-1' }, TS);
    assert.equal(paymentSummary(sqlite, id)?.state, 'paid');
    sqlite.prepare('DELETE FROM sales_payments WHERE order_id = ?').run(id);
    assert.equal(paymentSummary(sqlite, id)?.state, 'unpaid');
  } finally {
    cleanup();
  }
});
