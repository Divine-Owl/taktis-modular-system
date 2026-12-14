import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { createParty } from '@/core/parties/parties';
import { updateSettings } from '@/core/settings/settings';
import { findInvoice, invoiceView, issueInvoice, taxPortion } from '@/modules/sales/invoice';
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
  const product = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 55500, hppIdr: 30000 }, TS);
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
  let seq = 0;
  const order = (status = 'confirmed', totalIdr = 111000, subtotalIdr = 111000): string => {
    const id = `o-${seq++}`;
    handle.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 'owner-1', ?, ?)`,
      )
      .run(id, `SO-${String(seq).padStart(4, '0')}`, party.id, status, subtotalIdr, totalIdr, TS.toISOString(), TS.toISOString());
    handle.sqlite
      .prepare(
        `INSERT INTO sales_order_items
          (id, order_id, product_id, sku_snapshot, name_snapshot, qty, unit_price_idr, unit_hpp_idr, discount_idr, line_total_idr)
         VALUES (?, ?, ?, 'K-1', 'Kain', 2, 55500, 30000, 0, 111000)`,
      )
      .run(`i-${seq}`, id, product.id);
    return id;
  };
  return { ...handle, product, party, order };
}

test('the invoice number is allocated once per order', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    const id = order();
    const first = issueInvoice(sqlite, id, TS);
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    if (!first.ok) return;
    assert.equal(first.data.number, 'INV-0001');

    const second = issueInvoice(sqlite, id, new Date('2027-01-01T00:00:00.000Z'));
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.deepEqual(second.data, first.data);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_invoices').get() as { n: number }).n, 1);

    const other = issueInvoice(sqlite, order(), TS);
    assert.equal(other.ok, true);
    if (other.ok) assert.equal(other.data.number, 'INV-0002');
  } finally {
    cleanup();
  }
});

test('a reprint is stable after the tax rate and prices change', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    updateSettings(sqlite, { taxRateBp: 1100 }, TS);
    const id = order();
    const first = invoiceView(sqlite, id, TS);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.data.taxBp, 1100);
    assert.equal(first.data.invoice.total_idr, 111000);

    updateSettings(sqlite, { taxRateBp: 0, name: 'Toko Lain' }, TS);
    sqlite.prepare('UPDATE core_products SET price_idr = 99999 WHERE sku = ?').run('K-1');

    const second = invoiceView(sqlite, id, new Date('2027-02-02T00:00:00.000Z'));
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.deepEqual(second.data.invoice, first.data.invoice);
    assert.deepEqual(second.data.items, first.data.items);
    assert.equal(second.data.taxBp, 1100);
    assert.equal(second.data.business.name, 'Toko Lain');
    assert.equal(second.data.order.total_idr, 111000);
  } finally {
    cleanup();
  }
});

test('the tax line uses the stored rate, is inclusive, and keeps the order total', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    updateSettings(sqlite, { taxRateBp: 1100 }, TS);
    const id = order('paid', 111000);
    const view = invoiceView(sqlite, id, TS);
    assert.equal(view.ok, true);
    if (!view.ok) return;

    assert.equal(taxPortion(111000, 1100), 11000);
    assert.equal(view.data.invoice.tax_idr, 11000);
    assert.equal(view.data.invoice.tax_idr % 1, 0);
    assert.equal(view.data.invoice.total_idr, 111000);
    assert.equal(view.data.invoice.total_idr, view.data.order.total_idr);
    assert.equal(view.data.netIdr, 100000);
    assert.equal(taxPortion(111000, 0), 0);
  } finally {
    cleanup();
  }
});

test('a draft or cancelled order cannot be invoiced', () => {
  const { sqlite, order, cleanup } = fixture();
  try {
    for (const status of ['draft', 'cancelled']) {
      const result = issueInvoice(sqlite, order(status), TS);
      assert.equal(result.ok, false, status);
      if (!result.ok) assert.equal(result.reason, 'conflict');
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_invoices').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('the print stylesheet hides navigation and the page renders a print sheet', () => {
  const css = readFileSync(join(import.meta.dirname, '../../src/app/globals.css'), 'utf8');
  assert.match(css, /@media print\s*\{/);
  assert.match(css, /\[data-print='hide'\]\s*\{\s*display: none !important;/);
  assert.match(css, /\.print-sheet/);

  const layout = readFileSync(join(import.meta.dirname, '../../src/components/AppShell.tsx'), 'utf8');
  assert.match(layout, /data-print="hide"/);

  const page = readFileSync(
    join(import.meta.dirname, '../../src/app/(app)/sales/orders/[id]/invoice/page.tsx'),
    'utf8',
  );
  assert.match(page, /print-sheet/);
  assert.match(page, /invoice\.total_idr/);
  assert.match(page, /invoice\.tax_idr/);
});

test('an unknown order has no invoice', () => {
  const { sqlite, cleanup } = fixture();
  try {
    assert.equal(findInvoice(sqlite, 'nope'), null);
    assert.equal(issueInvoice(sqlite, 'nope', TS).ok, false);
  } finally {
    cleanup();
  }
});
