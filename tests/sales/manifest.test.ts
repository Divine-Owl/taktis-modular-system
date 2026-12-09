import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { dashboardCards } from '@/core/dashboard/cards';
import { clearPartyMergePorts } from '@/core/parties/merge-registry';
import { createParty } from '@/core/parties/parties';
import { salesAccess } from '@/modules/sales/access';
import { manifest, salesCardSummary } from '@/modules/sales/manifest';
import { salesPartyMergePort } from '@/modules/sales/ports/party-merge';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T10:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
  });
  const product = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  const target = createParty(handle.sqlite, { name: 'Budi Baru', phone: '081200000201', type: 'customer' }, TS).party;
  let seq = 0;
  const order = (input: { status: string; totalIdr?: number; paidIdr?: number; paidAt?: string }): string => {
    const id = `o-${seq++}`;
    handle.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at, paid_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 'owner-1', ?, ?, ?)`,
      )
      .run(
        id,
        `SO-${String(seq).padStart(4, '0')}`,
        party.id,
        input.status,
        input.totalIdr ?? 100000,
        input.totalIdr ?? 100000,
        TS.toISOString(),
        TS.toISOString(),
        input.paidAt ?? null,
      );
    if (input.paidIdr) {
      handle.sqlite
        .prepare(
          `INSERT INTO sales_payments (id, order_id, method, amount_idr, paid_at, recorded_by, created_at)
           VALUES (?, ?, 'transfer', ?, ?, 'owner-1', ?)`,
        )
        .run(`p-${id}`, id, input.paidIdr, TS.toISOString(), TS.toISOString());
    }
    return id;
  };
  return { ...handle, product, party, target, order };
}

test('the manifest declares permissions, nav, card, ports, events, and migrations', () => {
  assert.equal(manifest.id, 'sales');
  assert.equal(manifest.schemaVersion, 6);
  assert.deepEqual(manifest.permissions.map((entry) => entry.key), ['sales.write', 'sales.price_override']);
  assert.deepEqual(manifest.navItems.map((item) => [item.key, item.href]), [['sales.orders', '/sales']]);
  assert.equal(manifest.dashboard?.label, 'Penjualan');
  assert.deepEqual(manifest.jobs, []);
  assert.deepEqual(manifest.eventsProduced, [
    'sales.order.created',
    'sales.order.confirmed',
    'sales.order.paid',
    'sales.order.fulfilled',
    'sales.order.cancelled',
  ]);
  assert.deepEqual(manifest.eventsConsumed, []);
  assert.deepEqual(manifest.portsProvided, ['OrderPort', 'PartyMergePort']);
  assert.deepEqual(manifest.portsConsumed, [
    'CatalogPort',
    'PartyPort',
    'StockPort',
    'PaymentPort',
    'MessagingPort',
    'NumberingPort',
    'FilePort',
  ]);
  assert.deepEqual(manifest.migrations, [
    { file: '0001_init.sql' },
    { file: '0002_invoices.sql' },
    { file: '0003_returns.sql' },
    { file: '0004_gateway.sql' },
    { file: '0005_marketplace.sql' },
    { file: '0006_list_indexes.sql' },
  ]);
  assert.equal(manifest.navItems[0].permission, 'sales.write');
  assert.deepEqual(manifest.requires, [{ id: 'core', range: '^0.1' }]);
});

test("the card shows today's revenue and the unpaid count", () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    order({ status: 'paid', totalIdr: 100000, paidIdr: 100000, paidAt: '2026-12-10T08:00:00.000Z' });
    order({ status: 'fulfilled', totalIdr: 50000, paidIdr: 50000, paidAt: '2026-12-10T09:00:00.000Z' });
    order({ status: 'paid', totalIdr: 70000, paidIdr: 70000, paidAt: '2026-12-09T09:00:00.000Z' });
    order({ status: 'confirmed', totalIdr: 40000, paidIdr: 10000 });
    order({ status: 'draft', totalIdr: 30000 });

    const summary = salesCardSummary(sqlite, TS);
    assert.match(summary, /Rp150\.000 hari ini/);
    assert.match(summary, /2 belum lunas/);

    const cards = dashboardCards([manifest], ['sales'], sqlite);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].summary, salesCardSummary(sqlite));
    assert.equal(cards[0].href, '/sales');
    assert.equal(dashboardCards([manifest], []).length, 0);
  } finally {
    cleanup();
  }
});

test('the card falls back to the static summary without a live handle', () => {
  const cards = dashboardCards([manifest], ['sales']);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].summary, manifest.dashboard?.summary);
});

test('owner and staff pass the gate, a guest does not', () => {
  assert.deepEqual(salesAccess('owner'), { ok: true, role: 'owner' });
  assert.deepEqual(salesAccess('staff'), { ok: true, role: 'staff' });
  const guest = salesAccess(null);
  assert.equal(guest.ok, false);
  if (!guest.ok) {
    assert.equal(guest.status, 403);
    assert.equal(guest.code, 'forbidden');
  }
});

test('the empty list state is part of the page', async () => {
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(join(import.meta.dirname, '../../src/app/(app)/sales/page.tsx'), 'utf8');
  assert.match(page, /Belum ada pesanan/);
  assert.match(page, /salesAccess/);
});

test('the party merge port repoints orders once and is idempotent', () => {
  const { sqlite, party, target, order, cleanup } = fixture();
  try {
    clearPartyMergePorts();
    const first = order({ status: 'confirmed' });
    const second = order({ status: 'paid', totalIdr: 20000, paidIdr: 20000 });

    const moved = withTx(sqlite, (tx) => salesPartyMergePort.repoint(party.id, target.id, tx));
    assert.equal(moved, 2);
    const rows = sqlite.prepare('SELECT id, party_id, total_idr FROM sales_orders ORDER BY id').all() as Array<{
      id: string;
      party_id: string;
      total_idr: number;
    }>;
    assert.equal(rows.every((row) => row.party_id === target.id), true);
    assert.deepEqual(
      rows.map((row) => row.id),
      [first, second],
    );
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_orders').get() as { n: number }).n, 2);

    const again = withTx(sqlite, (tx) => salesPartyMergePort.repoint(party.id, target.id, tx));
    assert.equal(again, 0);
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});
