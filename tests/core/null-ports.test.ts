import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { createCatalogPort } from '../../src/core/parties/ports';
import { createProduct } from '../../src/core/catalog/catalog';
import { setLicenseState } from '../../src/core/license/license';
import { createParty } from '../../src/core/parties/parties';
import { createNullAdapters } from '../../src/core/ports/null-adapters';
import { ok } from '../../src/core/ports/result';
import type { LocationPort } from '../../src/core/ports/location';
import type { StockPort } from '../../src/core/ports/stock';
import { answerQuestion } from '../../src/modules/chatbot/answers';
import { confirmOrder } from '../../src/modules/sales/confirm';
import { getOrder } from '../../src/modules/sales/orders';
import { createReturn } from '../../src/modules/sales/returns';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');

function licenseSalesWithReturns(): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-test',
      modules: ['sales', 'chatbot'],
      addons: ['SL-09'],
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

test('sales confirmOrder and createReturn succeed with stock_verified=false when null StockPort/LocationPort are passed', async () => {
  licenseSalesWithReturns();
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
    addons: ['SL-09'],
  });
  try {
    const product = createProduct(handle.sqlite, { sku: 'kain', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
    const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000200', type: 'customer' }, TS).party;
    const orderId = 'o-standalone-1';
    const itemId = 'oi-standalone-1';

    handle.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at)
         VALUES (?, 'SO-0001', ?, 'draft', 50000, 50000, 20000, 'owner-1', ?, ?)`,
      )
      .run(orderId, party.id, TS.toISOString(), TS.toISOString());
    handle.sqlite
      .prepare(
        `INSERT INTO sales_order_items
          (id, order_id, product_id, sku_snapshot, name_snapshot, qty, unit_price_idr, unit_hpp_idr, discount_idr, line_total_idr)
         VALUES (?, ?, ?, 'KAIN', 'Kain', 1, 50000, 30000, 0, 50000)`,
      )
      .run(itemId, orderId, product.id);

    const nulls = createNullAdapters();
    const confirmed = await confirmOrder(
      handle.sqlite,
      { location: nulls.location, stock: nulls.stock },
      { orderId, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(confirmed.ok, true, confirmed.ok ? '' : confirmed.message);
    if (!confirmed.ok) return;
    assert.equal(confirmed.data.stockVerified, false);
    assert.equal(confirmed.data.locationId, null);
    assert.equal(confirmed.data.reservationId, null);
    assert.equal(getOrder(handle.sqlite, orderId)?.stock_verified, 0);

    // Move order to fulfilled to test standalone return with null StockPort
    handle.sqlite
      .prepare("UPDATE sales_orders SET status = 'fulfilled', fulfilled_at = ? WHERE id = ?")
      .run(TS.toISOString(), orderId);

    const returned = createReturn(
      handle.sqlite,
      {
        orderId,
        lines: [{ orderItemId: itemId, qty: 1, resellable: true, refundIdr: 50000 }],
        reason: 'barang rusak',
        idempotencyKey: 'ret-standalone-1',
        actorUserId: 'owner-1',
        stock: { port: nulls.stock, locationId: null },
      },
      TS,
    );
    assert.equal(returned.ok, true, returned.ok ? '' : returned.message);
    if (!returned.ok) return;
    assert.equal(returned.data.return.stock_returned, 0);
    assert.equal(returned.data.return.location_id, null);
  } finally {
    setLicenseState(null);
    handle.cleanup();
  }
});

test('chatbot answerQuestion handles null StockPort/LocationPort and available: null without throwing or leaking null', async () => {
  const handle = createTestDb({
    roots: [{ module: 'core', dir: CORE_DIR }],
  });
  try {
    createProduct(handle.sqlite, { sku: 'kain', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
    const catalog = createCatalogPort(handle.sqlite);
    const nulls = createNullAdapters();

    const withNullAdapters = await answerQuestion(
      handle.sqlite,
      'stok KAIN',
      {},
      { catalog, stock: nulls.stock, locations: nulls.location },
    );
    assert.equal(withNullAdapters.ok, true);
    if (!withNullAdapters.ok) return;
    assert.equal(withNullAdapters.data.kind, 'stock');
    assert.equal(withNullAdapters.data.available, false);

    const mockLocation: LocationPort = {
      async default() {
        return ok({ locationId: 'loc-1', name: 'Gudang' });
      },
      async list() {
        return ok([]);
      },
    };
    const nullAvailableStock: StockPort = {
      ...nulls.stock,
      async getAvailability() {
        return ok({ onHand: 0, reserved: 0, available: null });
      },
    };
    const withNullAvailable = await answerQuestion(
      handle.sqlite,
      'stok KAIN',
      {},
      { catalog, stock: nullAvailableStock, locations: mockLocation },
    );
    assert.equal(withNullAvailable.ok, true);
    if (!withNullAvailable.ok) return;
    assert.equal(withNullAvailable.data.available, false);
    assert.equal(withNullAvailable.data.answer.includes('null'), false);
  } finally {
    handle.cleanup();
  }
});
